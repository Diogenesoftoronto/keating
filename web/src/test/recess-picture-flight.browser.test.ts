import { expect, test } from "bun:test";
import { createRequire } from "node:module";
import { resolve } from "node:path";

test("a flight gate shows the attached picture needed to choose its answer", async () => {
	const entry = resolve(import.meta.dir, "recess-picture-fixture.tsx");
	const built = await Bun.build({
		entrypoints: [entry], target: "browser",
		external: ["@huggingface/*", "onnxruntime-web/*", "*?url"],
		define: { "process.env.NODE_ENV": '"production"' },
		// Supply a local sprite sheet in place of Vite’s bundled game art.
		files: {
			[resolve(import.meta.dir, "../components/recess/assets.ts")]: "export const sittingBot = undefined;",
			[resolve(import.meta.dir, "../hooks/keating-stream.ts")]: `
				export async function hybridStreamFn(_model, context) {
					return { result: async () => window.replyToRecessModel(context) };
				}
			`,
			[entry]: `
			import { createRoot } from "react-dom/client";
			import { compileLessonPack } from "../keating/habits/director";
			import { habitLesson } from "../keating/habits/lesson";
			import { packPictures, unloadablePictures, swapUnloadedPictures } from "../keating/habits/recess-images";
			import { RecessFlight } from "../components/recess/RecessFlight";
			import { RecessPatterns } from "../components/recess/engine/patterns";

			const canvas = document.createElement("canvas");
			canvas.width = 80; canvas.height = 40;
			const context = canvas.getContext("2d");
			context.fillStyle = "blue"; context.fillRect(0, 0, 40, 40);
			context.fillStyle = "red"; context.fillRect(40, 0, 40, 40);
			const data = canvas.toDataURL().split(",")[1];
			const lesson = habitLesson([
				{role: "user-with-attachments", content: [
					{type: "text", text: "Teach me to compare parts of this picture."},
					{type: "image", filename: "sample.png", mimeType: "image/png", data},
				]},
				{role: "assistant", content: "A half is one of two equal parts. Equal areas cover the same amount of space. A boundary marks where one region ends and another begins."},
			]);
			let calls = 0;
			window.replyToRecessModel = ({ messages }) => {
				const parts = messages[0].content;
				if (!Array.isArray(parts) || !parts.some(part => part.type === "image" && part.data === data)) {
					throw new Error("The Recess model did not receive the lesson picture.");
				}
				const pictureId = /^Picture (.+):$/.exec(parts.find(part => part.type === "text" && part.text.startsWith("Picture ")).text)[1];
				const result = ++calls === 1 ? {
					subject: "maths", title: "Equal areas", tldr: "A half is one of two equal parts.", myths: [],
					gates: [
						{ q: "What color is the left half of this picture?", a: ["Blue", "Red", "Green"], image: pictureId },
						{ q: "How many equal parts make two halves?", a: ["Two", "Three", "Four"] },
					],
					revive: [{ q: "What marks where one region ends?", a: ["A boundary", "A center", "An angle"] }],
					wall: ["Halves", "Equal parts", "Areas", "Regions", "Boundaries", "Compare"],
					boss: { name: "The Boundary", taunts: { intro: "Draw the line.", phase: [], low: "Too far.", defeat: "Divided." } },
				} : {
					mythsCorrected: true, summaryAccurate: true, subjectAccurate: true,
					questions: Array.from({ length: 3 }, () => ({ singleCorrect: true, supported: true })),
				};
				return { stopReason: "stop", content: [{ type: "text", text: JSON.stringify(result) }] };
			};
			const pack = await compileLessonPack({ provider: "browser", input: ["text", "image"] }, lesson, new AbortController().signal);
			if (!pack || calls !== 2) throw new Error("The Recess image question did not pass compilation and review.");
			const play = swapUnloadedPictures(pack, await unloadablePictures(packPictures(pack)), []);
			// Move the scripted gate to takeoff. The engine builds and dispatches the real gate.
			const script = RecessPatterns.script;
			RecessPatterns.script = (run, scene) => { run.startGates(0); return script(run, scene); };
			const sheet = new Image(); sheet.src = document.createElement("canvas").toDataURL(); await sheet.decode();
			const host = document.querySelector("main");
			createRoot(host).render(<RecessFlight pack={play} lesson={lesson} host={host} column={null} dark={false}
				assets={{sheet, rows: {hover: 0}, equipment: {}, hasJetpack: false}}
				condition={{charge: 1, shine: 1, tune: 1}}
				settings={{calm: true, control: "follow", skin: "ink", sound: false, bombKind: "eureka", opacity: 30}}
				onFailure={message => { throw new Error(message); }} onEnd={() => {}} />);
		` },
	});
	if (!built.success) throw new AggregateError(built.logs, "Recess flight fixture build failed");
	const js = await built.outputs.find(output => output.path.endsWith(".js"))!.text();
	const { chromium } = createRequire(resolve(import.meta.dir, "../../../spikes/flue-host/package.json"))("playwright");
	const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
	try {
		const page = await browser.newPage();
		const errors: string[] = [];
		page.on("pageerror", (error: Error) => errors.push(error.message));
		await page.setContent('<main style="position:relative;height:80vh"></main>');
		await page.addStyleTag({ path: resolve(import.meta.dir, "../components/recess/recess.css") });
		await page.addScriptTag({ type: "module", content: js });
		const gate = page.locator(".recess-gate");
		await gate.getByText("What color is the left half of this picture?").waitFor({ timeout: 5000 });
		await gate.getByRole("button", { name: /Answer \d+: Blue/ }).waitFor();
		const picture = gate.getByRole("img", { name: "sample.png" });
		expect(await picture.isVisible()).toBe(true);
		const leftPixel = await picture.evaluate(async (image: HTMLImageElement) => {
			await image.decode();
			const canvas = document.createElement("canvas");
			const context = canvas.getContext("2d")!;
			context.drawImage(image, 0, 0);
			return Array.from(context.getImageData(20, 20, 1, 1).data);
		});
		expect(leftPixel).toEqual([0, 0, 255, 255]);
		expect(errors).toEqual([]);
	} finally {
		await browser.close();
	}
}, 30_000);
