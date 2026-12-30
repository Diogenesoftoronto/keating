import { afterAll, beforeAll, expect, test } from "bun:test";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import type { CodeExplainerLineRange, CodeExplainerSpec } from "@keating/learner-contracts";
import { explainerCaptions, explainerChapters, planTiming, sentenceAt, speakable, type ExplainerTiming } from "../../../shared/code-explainer/index.js";
import { planSteps } from "../../../shared/code-explainer/timing.js";
import type { FilmChapter } from "../components/code-explainer/CodeExplainerPlayer";
import { silence } from "./silence";

const spec: CodeExplainerSpec = await Bun.file(resolve(import.meta.dir, "../../../video/code-explainer/open-work-change/spec.json")).json();
const timing = planTiming(spec);
/** The same film cut to a recording that says something for three seconds in every scene. */
const spoken = planTiming(spec, Object.fromEntries(spec.scenes.map((scene) => [scene.id, 3])));

type Fixture = { chapters: FilmChapter[]; said: Array<{ text: string; voice: string }> };

// Playwright belongs to another package of this repository, so its types are out of reach here.
let browser: any;
let server: ReturnType<typeof Bun.serve>;

beforeAll(async () => {
	const entry = resolve(import.meta.dir, "code-explainer-player-fixture.tsx");
	const built = await Bun.build({
		entrypoints: [entry], target: "browser", external: ["*.woff2"], define: { "process.env.NODE_ENV": '"production"' }, naming: "[name].[ext]",
		files: { [entry]: `
			import { createRoot } from "react-dom/client";
			import { AnimationPlayer } from "../components/AnimationPlayer";
			import { CodeExplainerCard } from "../components/code-explainer/CodeExplainerCard";
			import { CodeExplainerPlayer } from "../components/code-explainer/CodeExplainerPlayer";
			const get = async (path) => (await fetch(path)).json();
			const narrated = location.pathname === "/narrated";
			// Held in memory, so the browser can jump about in it as it can with a file from a real server.
			const audio = narrated ? URL.createObjectURL(await (await fetch("/narration.wav")).blob()) : undefined;
			const spec = await get("/spec.json");
			const props = { spec: location.pathname === "/read" ? { ...spec, language: "fr" } : spec, audio, timing: narrated ? await get("/timing.json") : undefined };
			window.chapters = [];
			const source = JSON.stringify(props.spec);
			createRoot(document.querySelector("main")).render(location.pathname === "/stored"
				? <><CodeExplainerCard source={source} /><AnimationPlayer scene={source} renderer="hyperframes" manifest={JSON.stringify({ kind: "code-explainer", topic: props.spec.title })} /></>
				: <CodeExplainerPlayer {...props} onChapter={(chapter) => window.chapters.push(chapter)} />);
		` },
	});
	if (!built.success) throw new AggregateError(built.logs, "The player fixture did not build");
	const outputs = new Map(built.outputs.map((output) => [`/${output.path.replace(/^\.?\//, "")}`, output]));
	server = Bun.serve({
		hostname: "127.0.0.1", port: 0,
		fetch(request) {
			const { pathname } = new URL(request.url);
			const output = outputs.get(pathname);
			if (output) return new Response(output);
			if (pathname === "/spec.json") return Response.json(spec);
			if (pathname === "/timing.json") return Response.json(spoken);
			if (pathname === "/narration.wav") return new Response(silence(spoken.total));
			// The buttons are drawn on the site's own marble.
			if (pathname.startsWith("/textures/")) return new Response(Bun.file(resolve(import.meta.dir, `../../public${pathname}`)));
			if (!["/", "/narrated", "/read", "/stored"].includes(pathname)) return new Response(null, { status: 404 });
			const styles = [...outputs.keys()].filter((path) => path.endsWith(".css")).map((path) => `<link rel="stylesheet" href="${path}">`).join("");
			return new Response(`<!doctype html>${styles}<main></main><script type="module" src="/code-explainer-player-fixture.js"></script>`, { headers: { "Content-Type": "text/html" } });
		},
	});
	const { chromium } = createRequire(resolve(import.meta.dir, "../../../spikes/flue-host/package.json"))("playwright");
	browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
}, 60_000);

afterAll(async () => {
	await browser?.close();
	await server?.stop(true);
});

async function open(path: string, planned: ExplainerTiming, prepare?: () => void) {
	const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
	page.setDefaultTimeout(10_000);
	if (prepare) await page.addInitScript(prepare);
	const problems: string[] = [];
	page.on("pageerror", (error: Error) => problems.push(error.message));
	page.on("console", (message: any) => { if (message.type() === "error") problems.push(message.text()); });
	page.on("request", (request: any) => { if (!request.url().startsWith(server.url.origin) && !/^(?:blob|data):/.test(request.url())) problems.push(`asked for ${request.url()}`); });
	await page.goto(new URL(path, server.url).href);
	await page.getByRole("button", { name: "Play", exact: true }).waitFor();
	const frame = (await (await page.waitForSelector(".cx-stage iframe")).contentFrame())!;
	await frame.waitForFunction(() => Boolean((window as any).__timelines?.["code-explainer"]));
	const picture = (): Promise<number> => frame.evaluate(() => (window as any).__timelines["code-explainer"].time());
	/** Moves the slider the way a pointer does, and waits until the picture has followed. */
	const seek = async (seconds: number) => {
		await page.getByRole("slider", { name: "Position in the film" }).evaluate((node: HTMLInputElement, value: number) => {
			Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(node, String(value));
			node.dispatchEvent(new Event("input", { bubbles: true }));
		}, seconds);
		await frame.waitForFunction((wanted: number) => Math.abs((window as any).__timelines["code-explainer"].time() - wanted) < 0.05, seconds);
	};
	return { page, frame, picture, seek, problems, chapters: explainerChapters(spec, planned) };
}

const told = (page: any): Promise<FilmChapter[]> => page.evaluate(() => (window as unknown as Fixture).chapters);

test("every chapter lights the lines its scene is about, where a viewer can see them", async () => {
	const { page, frame, seek, problems, chapters } = await open("/", timing);
	const buttons = page.locator(".cx-chapters button");
	expect(await buttons.count()).toBe(spec.scenes.length);
	expect(await told(page)).toEqual([]);

	for (const [index, scene] of spec.scenes.entries()) {
		const { id, title, path, startLine, endLine, revision } = chapters[index]!;
		await buttons.nth(index).click();
		expect((await told(page)).at(-1)).toEqual({ index, id, title, ...(path ? { path, startLine, endLine } : {}), ...(revision ? { revision } : {}) });
		await page.getByRole("button", { name: "Pause", exact: true }).click();

		const { layout } = scene;
		if (layout.type !== "code" && layout.type !== "split" && layout.type !== "diff") continue;
		const starts = planSteps(scene, timing.scenes[index]!);
		for (const [position, step] of layout.steps.entries()) {
			await seek(timing.scenes[index]!.start + starts[position]! + 0.75);
			const shown: { visible: number; rows: Array<{ now: number; old: number; lit: boolean; top: number; bottom: number; seen: boolean }>; bands: Array<{ top: number; bottom: number }> } = await frame.evaluate((scene: string) => {
				const root = document.querySelector(`section[data-scene="${scene}"]`)!;
				const visible = [...document.querySelectorAll("section.clip > .in")].filter((other) => getComputedStyle(other).visibility !== "hidden").length;
				const view = root.querySelector(".view")!.getBoundingClientRect();
				const rows = [...root.querySelectorAll<HTMLElement>(".line")].map((row) => {
					const { top, bottom } = row.getBoundingClientRect();
					return { now: Number(row.dataset.n ?? 0), old: Number(row.dataset.old ?? 0), lit: Number(getComputedStyle(row).opacity) > 0.95, top, bottom, seen: top >= view.top - 1 && bottom <= view.bottom + 1 };
				}).filter((row) => row.bottom > row.top);
				const bands = [...root.querySelectorAll(".band")].filter((band) => Number(getComputedStyle(band).opacity) > 0.95).map((band) => band.getBoundingClientRect()).map(({ top, bottom }) => ({ top, bottom }));
				return { visible, rows, bands };
			}, scene.id);
			const at = `${scene.id}, step ${position + 1}`;
			expect(shown.visible, at).toBe(1);
			const within = (ranges: readonly CodeExplainerLineRange[] | undefined, line: number) => line > 0 && Boolean(ranges?.some((range) => line >= range.startLine && line <= range.endLine));
			const [now, old] = "highlight" in step ? [step.highlight, undefined] : [step.after, step.before];
			const wanted = shown.rows.filter((row) => within(now, row.now) || within(old, row.old));
			const lit = shown.rows.filter((row) => row.lit);
			if (!now?.length && !old?.length) {
				expect(lit, at).toHaveLength(shown.rows.length);
				continue;
			}
			expect(lit.map((row) => [row.now, row.old]), at).toEqual(wanted.map((row) => [row.now, row.old]));
			expect(wanted.length, at).toBeGreaterThan(0);
			expect(wanted.every((row) => row.seen), `${at} is in view`).toBe(true);
			// The highlight is a separate layer behind the lines, so it has to be checked against them.
			for (const row of wanted) expect(shown.bands.some((band) => band.top <= row.top + 1 && band.bottom >= row.bottom - 1), `${at}, band behind line ${row.now || row.old}`).toBe(true);
			for (const row of shown.rows.filter((other) => !other.lit)) expect(shown.bands.some((band) => band.top < row.bottom - 2 && band.bottom > row.top + 2), `${at}, no band behind line ${row.now || row.old}`).toBe(false);
		}
	}
	expect(problems).toEqual([]);
	await page.close();
}, 90_000);

test("plays on into the next chapter, answers the keyboard, and shows its captions where they can be read", async () => {
	const { page, frame, picture, seek, problems, chapters } = await open("/", timing);
	await seek(chapters[2]!.start - 0.5);
	await page.waitForFunction(() => (window as unknown as Fixture).chapters.length === 1);
	await page.keyboard.press("k"); // Nothing in the player has the focus yet, so this is not for it.
	expect(await picture()).toBeCloseTo(chapters[2]!.start - 0.5, 1);
	await page.getByRole("button", { name: "Play", exact: true }).click();
	await page.waitForFunction(() => (window as unknown as Fixture).chapters.at(-1)?.index === 2);
	expect((await told(page)).map((chapter) => chapter.index)).toEqual([1, 2]);
	expect(await page.locator(".cx-chapters [aria-current=step]").innerText()).toContain(chapters[2]!.title);

	await page.keyboard.press("k");
	await page.getByRole("button", { name: "Play", exact: true }).waitFor();
	await page.keyboard.press("n");
	await frame.waitForFunction((start: number) => { const time = (window as any).__timelines["code-explainer"].time(); return time >= start && time < start + 0.6; }, chapters[3]!.start);
	await page.keyboard.press("ArrowRight");
	await page.keyboard.press("ArrowRight");
	await frame.waitForFunction((start: number) => (window as any).__timelines["code-explainer"].time() > start + 9.9, chapters[3]!.start);
	await page.keyboard.press("Home");
	await frame.waitForFunction(() => (window as any).__timelines["code-explainer"].time() === 0);

	const { start, end, lines } = explainerCaptions(spec, timing)[3]!;
	await seek((start + end) / 2);
	const inPicture = () => frame.evaluate(() => [...document.querySelectorAll<HTMLElement>(".cap p")].filter((caption) => caption.offsetParent && getComputedStyle(caption).visibility !== "hidden").map((caption) => caption.innerText.replace(/\s+/g, " ")));
	expect(await inPicture()).toEqual([lines.join(" ")]);
	await page.keyboard.press("c");
	await frame.waitForFunction(() => document.documentElement.dataset.captions === "off");
	expect(await inPicture()).toEqual([]);
	await page.keyboard.press("c");
	await page.setViewportSize({ width: 390, height: 800 });
	await frame.waitForFunction(() => document.documentElement.dataset.captions === "off");
	expect(await page.locator(".cx-caption").innerText()).toBe(lines.join(" "));
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

	await page.getByRole("tab", { name: "Transcript" }).click();
	expect(await page.locator(".cx-transcript p").count()).toBe(spec.scenes.length);
	expect(problems).toEqual([]);
	await page.close();
}, 60_000);

test("a recording leads the picture: together they play, pause, jump and find back in step", async () => {
	const { page, picture, problems, chapters } = await open("/narrated", spoken);
	const sound = (): Promise<{ at: number; paused: boolean; muted: boolean }> => page.locator("audio").evaluate((audio: HTMLAudioElement) => ({ at: audio.currentTime, paused: audio.paused, muted: audio.muted }));
	/** Waits until the sound is past a moment with the picture beside it. The picture is read between two readings of the sound, because a busy machine takes its time over each. */
	const together = async (from: number) => {
		await page.waitForFunction((from: number) => document.querySelector("audio")!.currentTime > from, from);
		for (let tries = 0; tries < 20; tries++) {
			const [before, seen, after] = [await sound(), await picture(), await sound()];
			if (seen > before.at - 0.3 && seen < after.at + 0.3) return;
			await page.waitForTimeout(100);
		}
		throw new Error(`The picture did not follow the sound past ${from}`);
	};
	await page.getByRole("button", { name: "Play", exact: true }).click();
	await together(0.8);

	await page.getByRole("button", { name: "Pause", exact: true }).click();
	const rest = await sound();
	expect(rest.paused).toBe(true);
	await page.waitForTimeout(300);
	expect((await sound()).at).toBe(rest.at);

	await page.locator(".cx-chapters button").nth(4).click();
	await together(chapters[4]!.start + 0.3);

	// Sound that runs away from the picture stands in for a page that drops frames.
	await page.locator("audio").evaluate((audio: HTMLAudioElement) => { audio.playbackRate = 1.5; });
	await together(chapters[4]!.start + 3);

	await page.getByRole("button", { name: "Narration", exact: true }).click();
	expect(await sound()).toMatchObject({ paused: false, muted: true });
	expect(problems).toEqual([]);
	await page.close();
}, 60_000);

/** Runs in the page: a device whose voices turn up late, as Chrome's do, and never finish a sentence by themselves. */
function device() {
	class Synthesiser extends EventTarget {
		speaking = false;
		pending = false;
		private voices: Array<{ name: string; lang: string; localService: boolean; voiceURI: string }> = [];
		getVoices() { return this.voices; }
		speak(utterance: SpeechSynthesisUtterance) {
			(window as unknown as Fixture).said.push({ text: utterance.text, voice: utterance.voice!.name });
			this.speaking = true;
		}
		cancel() { this.speaking = false; }
		arrive() {
			this.voices = [["English", "en-US", true], ["Online", "fr-FR", false], ["French", "fr-FR", true]].map(([name, lang, localService]) => ({ name, lang, localService, voiceURI: name }) as SpeechSynthesisVoice);
			this.dispatchEvent(new Event("voiceschanged"));
		}
	}
	class Utterance { constructor(readonly text: string) {} }
	Object.assign(window, { said: [] });
	for (const [name, value] of Object.entries({ speechSynthesis: new Synthesiser(), SpeechSynthesisUtterance: Utterance })) Object.defineProperty(window, name, { value });
}

test("the device's own voice reads a silent film when the learner asks, and stops with it", async () => {
	const { page, seek, problems } = await open("/read", timing, device);
	const said = (): Promise<Fixture["said"]> => page.evaluate(() => (window as unknown as Fixture).said);
	const reading = page.getByRole("button", { name: "Read aloud", exact: true });
	expect(await reading.count()).toBe(0);
	await page.evaluate(() => (speechSynthesis as unknown as { arrive(): void }).arrive());
	expect(await reading.getAttribute("aria-pressed")).toBe("false");

	const { start } = timing.scenes[1]!;
	const [play, pause] = ["Play", "Pause"].map((name) => page.getByRole("button", { name, exact: true }));
	await seek(start - 1);
	await play.click();
	await page.waitForTimeout(300);
	expect(await said()).toEqual([]);
	await pause.click();
	await seek(start);
	await page.keyboard.press("m");
	expect(await reading.getAttribute("aria-pressed")).toBe("true");
	expect(await said()).toEqual([]);

	await play.click();
	expect(await said()).toEqual([{ text: speakable(sentenceAt(timing, start)!.text, "fr"), voice: "French" }]);
	await pause.click();
	expect(await page.evaluate(() => speechSynthesis.speaking)).toBe(false);
	await play.click();
	expect(await said()).toHaveLength(2);
	await reading.click();
	expect(await page.evaluate(() => speechSynthesis.speaking)).toBe(false);
	expect(await pause.count()).toBe(1);

	expect(await page.locator(".cx-chapters [lang=fr]").count()).toBe(spec.scenes.length);
	expect(problems).toEqual([]);
	await page.close();
}, 60_000);

test("the same film plays in a conversation and from the library, one at a time", async () => {
	const page = await browser.newPage({ viewport: { width: 760, height: 1400 } });
	page.setDefaultTimeout(10_000);
	await page.goto(new URL("/stored", server.url).href);
	const [chat, library] = [page.locator(".cx-card .cx"), page.locator(".animation-player .cx")];
	await chat.getByRole("button", { name: "Play", exact: true }).click();
	await chat.getByRole("button", { name: "Pause", exact: true }).waitFor();
	await library.getByRole("button", { name: "Play", exact: true }).click();
	await library.getByRole("button", { name: "Pause", exact: true }).waitFor();
	await chat.getByRole("button", { name: "Play", exact: true }).waitFor();
	await page.close();
}, 60_000);
