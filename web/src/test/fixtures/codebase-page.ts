import { createRequire } from "node:module";
import { resolve } from "node:path";
import type { CodebaseStory, FetchLike } from "../../../../shared/codebase/index.js";
import type { IndexerRequest, IndexerResults } from "../../keating/codebase/indexer.worker";
import type { CodebaseProgress } from "../../keating/codebase/progress";
import type { SavedCodebase } from "../../keating/codebase/store";
import type { BrowserQuestionJudgement } from "../../keating/judgement/browser-grading";
import type { ActivityMaterial, CourseEvidence, SelfPacedCourse } from "../../keating/self-paced/contract";
import type { PrepJob } from "../../keating/self-paced/jobs";

/** What a browser holds of a repository somebody opened in it before. */
export interface Kept {
	codebase: SavedCodebase;
	texts: Record<string, string>;
	story?: CodebaseStory;
	progress?: CodebaseProgress;
}

/** Everything a browser holds of one self-paced course. */
export interface StoredCourse {
	course: SelfPacedCourse;
	materials: ActivityMaterial[];
	evidence: CourseEvidence[];
	jobs: PrepJob[];
}

export interface CodebaseVisit {
	// Playwright belongs to another package of this repository, so its types are out of reach here.
	page: any;
	/** What went wrong on the page, and every address outside it that was asked for and not answered here. */
	problems: string[];
	/** Goes to an address of the site, on a page of its own at a later time. What the browser keeps stays. */
	later(path: string, at: number): Promise<CodebaseVisit>;
	/** What this device has written down about the learner and the repository. */
	progress(key: string): Promise<CodebaseProgress>;
	/** What the page has sent to the tutor, on a site that has one. */
	sent(): Promise<string[]>;
	/** The self-paced courses on this device, the latest first. */
	courses(): Promise<StoredCourse[]>;
	close(): Promise<void>;
}

/** What the page asks a model, and what the model writes back. */
export type Scripted = (request: { systemPrompt: string; asked: string }) => string | Promise<string>;

export interface VisitOptions {
	path: string;
	/** The time the visit begins at. The clock runs on from there. */
	at: number;
	kept?: Kept[];
	learning?: StoredCourse[];
	/** Writes the plans and materials of self-paced courses. Without it, no model is connected. */
	model?: Scripted;
	/** Reads answers in words. Without it they are read as on a device where nobody set up a judge. */
	judge?(answer: { id: string; question: string; learnerAnswer: string }): BrowserQuestionJudgement | Promise<BrowserQuestionJudgement>;
	/** Does what the worker does that reads repositories. Without it nothing is read. */
	indexer?(request: IndexerRequest): Promise<IndexerResults[keyof IndexerResults]> | IndexerResults[keyof IndexerResults];
	/** What the tutor has said before, on a site that has one. */
	replies?: Array<{ text: string; at: number }>;
	/** Answers for addresses outside the site, by their start. Anything else outside is refused. */
	outside?: Record<string, (url: URL) => unknown>;
	/** Stands in for the forges: what the pages and the worker that reads repositories ask for outside the site, and `outside` does not answer, goes here. It says itself what is not there. */
	forge?: FetchLike;
	viewport?: { width: number; height: number };
	/** The learner uses a finger, as on a phone. */
	hasTouch?: boolean;
}

export interface CodebaseSite {
	visit(options: VisitOptions): Promise<CodebaseVisit>;
	close(): Promise<void>;
}

const LOADING = 60_000;
const MODULES = ["@huggingface/tokenizers", "@huggingface/transformers", "onnxruntime-web", "onnxruntime-web/webgpu", "onnxruntime-web/wasm"];

/** Where the pages would talk to a model, they ask the test instead. Everything around that is the real thing. */
const DOUBLES: ReadonlyArray<{ asked: string; from: string; module(file: string): string }> = [
	{ asked: "../../rooms/facilitator-model", from: "self-paced/agent.ts", module: () => `export async function resolveFacilitatorModel() {
		if (!window.scripted.model) throw new Error("No model is connected. Choose one in Chat.");
		return { id: "scripted", name: "A scripted model" };
	}` },
	{ asked: "../../hooks/keating-stream", from: "self-paced/agent.ts", module: () => `export const hybridStreamFn = async (model, { systemPrompt, messages }, { signal }) => ({ result: async () => {
		const response = await fetch("/model", { method: "POST", body: JSON.stringify({ systemPrompt, asked: messages.map(({ content }) => content).join("\\n") }), signal });
		if (!response.ok) throw new Error(await response.text());
		return { content: [{ type: "text", text: await response.text() }], usage: { totalTokens: 500 } };
	} });` },
	{ asked: "./marking", from: "self-paced/controller.ts", module: (file) => `import { readAnswer as real } from ${JSON.stringify(file)};
	export * from ${JSON.stringify(file)};
	export const readAnswer = async (answer, signal) => {
		if (!window.scripted.judge) return real(answer, signal);
		const response = await fetch("/judge", { method: "POST", body: JSON.stringify(answer), signal });
		if (!response.ok) throw new Error(await response.text());
		return response.json();
	};` },
];

/** Asks the test wherever the page would start a worker. */
const INDEXER = `window.Worker = class extends EventTarget {
	terminate() {}
	async postMessage(request) {
		const response = await fetch("/indexer", { method: "POST", body: JSON.stringify(request) });
		const data = response.ok ? { kind: "done", result: await response.json() } : { kind: "failed", message: await response.text() };
		this.dispatchEvent(new MessageEvent("message", { data }));
	}
};`;

/** The parts of a conversation that talk to a model or an account. What the codebase pages put around them is the real thing. */
const CONVERSATION: Readonly<Record<string, string>> = {
	"src/components/AssistantChatPanel.tsx": `
		import { ReaderReply } from "./documents/ReaderReply";
		const send = async (text) => { (window.sent ??= []).push(text); };
		export const AssistantChatPanel = ({ reader }) => <section aria-label="Conversation">
			{window.scripted.replies.map(({ text, at }) => <ReaderReply key={at} reader={reader} content={text} writtenAt={at} />)}
			{reader.footer({ session: "s", reply: "", draft: "", failed: false, busy: false, send })}
		</section>;`,
	"src/components/ChatsAbout.tsx": "export const ChatsAbout = () => null;",
	"src/components/documents/tutor-access.tsx": `export const useTutorAccess = () => ["account", () => undefined]; export const useAskedBefore = () => undefined; export const TutorAccessPrompt = () => null;`,
	"src/hooks/useKeatingAgent.tsx": "export const useKeatingAgent = ({ document }) => { window.tutorPrompt = document.prompt; window.tutorTools = document.source.tools; return { chatPanelRef: { current: null }, dialogs: null }; };",
};

/**
 * The pages for learning a codebase and those of self-paced courses, built as
 * they are for a visitor and opened in a real browser. The tutor is left out,
 * because it talks to a model, unless `tutor` asks for all of it but that.
 */
export async function openCodebaseSite({ tutor = false }: { tutor?: boolean } = {}): Promise<CodebaseSite> {
	const web = resolve(import.meta.dir, "../../..");
	const entry = resolve(web, "src/test/codebase-site-fixture.tsx");
	const built = await Bun.build({
		entrypoints: [entry], target: "browser", splitting: true, publicPath: "/", naming: { entry: "app.[ext]", chunk: "[hash].[ext]", asset: "[hash].[ext]" },
		external: [...MODULES, "*?url", "*?raw", "*?worker", "/textures/*"], define: { "process.env.NODE_ENV": '"production"', "import.meta.env": "({})" },
		loader: { ".woff2": "file", ".png": "file", ".webp": "file", ".svg": "file", ".mp3": "file" },
		plugins: [{
			name: "scripted-models",
			setup(build) {
				for (const { asked, from, module } of DOUBLES) {
					const file = resolve(web, "src/keating/self-paced", `${asked}.ts`);
					build.onResolve({ filter: new RegExp(`^${asked.replace(/[./]/g, "\\$&")}$`) }, ({ importer }) => importer.endsWith(from) ? { path: asked, namespace: "scripted" } : undefined);
					build.onLoad({ filter: new RegExp(`^${asked.replace(/[./]/g, "\\$&")}$`), namespace: "scripted" }, () => ({ loader: "js", contents: module(file), resolveDir: web }));
				}
			},
		}],
		files: {
			...(tutor ? Object.fromEntries(Object.entries(CONVERSATION).map(([path, code]) => [resolve(web, path), code])) : { [resolve(web, "src/components/codebase/CodeTutor.tsx")]: "export default () => <p>The tutor</p>;" }),
			[entry]: `
				import "../base.css";
				import "../../styled-system/styles.css";
				import "../components/keating-kit.css";
				import "../learner-accessibility.css";
				import "../keating-type.css";
				import { createRoot } from "react-dom/client";
				import { createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from "@tanstack/react-router";
				import { Codebases } from "../pages/Codebases";
				import { CodebaseWorkspace } from "../pages/CodebaseWorkspace";
				import { SelfPacedCourse, SelfPacedIndex } from "../pages/SelfPaced";
				import { codebaseSearch } from "../keating/codebase/address";
				import { listCodebases, loadProgress, saveCodebase, saveProgress, saveStory, saveTexts, snapshotId } from "../keating/codebase/store";
				import { selfPacedStore } from "../keating/self-paced/store";
				const learning = selfPacedStore();
				if (!(await listCodebases()).length && !(await learning.listCourses()).length) {
					const kept = await (await fetch("/kept.json")).json();
					for (const { codebase, texts, story, progress } of kept.codebases) {
						await saveCodebase(codebase);
						await saveTexts(snapshotId(codebase.repo), Object.entries(texts));
						if (story) await saveStory(codebase.key, story);
						if (progress) await saveProgress(progress);
					}
					for (const { course, materials, evidence, jobs } of kept.learning) {
						await learning.putCourse(course);
						for (const row of materials) await learning.putMaterial(row);
						for (const row of evidence) await learning.addEvidence(row);
						for (const row of jobs) await learning.putJob(row);
					}
				}
				window.loadProgress = loadProgress;
				window.loadCourses = async () => Promise.all((await learning.listCourses()).sort((a, b) => b.updatedAt - a.updatedAt).map(async (course) => ({
					course, materials: await learning.listMaterials(course.id), evidence: (await learning.listEvidence(course.id)).sort((a, b) => a.at - b.at), jobs: await learning.listJobs(course.id),
				})));
				const root = createRootRoute({ component: Outlet });
				const routes = [
					createRoute({ getParentRoute: () => root, path: "/code/", component: Codebases }),
					createRoute({ getParentRoute: () => root, path: "/code/$", validateSearch: codebaseSearch.parse, component: CodebaseWorkspace }),
					createRoute({ getParentRoute: () => root, path: "/learn", component: SelfPacedIndex }),
					createRoute({ getParentRoute: () => root, path: "/learn/$courseId", component: SelfPacedCourse }),
					createRoute({ getParentRoute: () => root, path: "/$", component: () => <p>Another page</p> }),
				];
				createRoot(document.querySelector("main")).render(<RouterProvider router={createRouter({ routeTree: root.addChildren(routes) })} />);
			`,
		},
	});
	if (!built.success) throw new AggregateError(built.logs, "The codebase pages did not build");
	// The pages ask for the worker by the name it has beside them.
	const worker = await Bun.build({ entrypoints: [resolve(web, "src/keating/codebase/indexer.worker.ts")], target: "browser", define: { "process.env.NODE_ENV": '"production"' } });
	if (!worker.success) throw new AggregateError(worker.logs, "The worker that reads repositories did not build");
	const outputs = new Map(built.outputs.map((output) => [`/${output.path.replace(/^\.?\//, "")}`, output]));
	const styles = [...outputs.keys()].filter((path) => path.endsWith(".css")).map((path) => `<link rel="stylesheet" href="${path}">`).join("");
	const imports = JSON.stringify({ imports: Object.fromEntries(MODULES.map((name) => [name, "/nothing.js"])) });
	const server = Bun.serve({
		hostname: "127.0.0.1", port: 0,
		fetch(request) {
			const { pathname } = new URL(request.url);
			const output = outputs.get(pathname);
			if (output) return new Response(output);
			if (pathname === "/indexer.worker.ts") return new Response(worker.outputs[0], { headers: { "Content-Type": "text/javascript" } });
			if (pathname === "/nothing.js") return new Response("export const env = {}, Tokenizer = undefined, pipeline = undefined; export default {};", { headers: { "Content-Type": "text/javascript" } });
			// Nothing has been prepared for this site. A page about a file is called after it.
			if (/\.\w+$/.test(pathname) && !pathname.startsWith("/code/")) return new Response(null, { status: 404 });
			return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Keating</title><script type="importmap">${imports}</script>${styles}<main></main><script type="module" src="/app.js"></script></html>`, { headers: { "Content-Type": "text/html" } });
		},
	});
	const { chromium } = createRequire(resolve(web, "../spikes/flue-host/package.json"))("playwright");
	const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });

	return {
		async visit({ path, at, kept = [], learning = [], model, judge, indexer, replies = [], outside = {}, forge, viewport = { width: 1280, height: 900 }, hasTouch = false }) {
			const context = await browser.newContext({ viewport, hasTouch, reducedMotion: "reduce" });
			await context.addInitScript((scripted: object) => { Object.assign(window, { scripted }); }, { model: model !== undefined, judge: judge !== undefined, replies });
			if (indexer) await context.addInitScript(INDEXER);
			const problems: string[] = [];
			const scripted = async (route: any, answer: () => string | Promise<string>) => {
				try { await route.fulfill({ body: await answer() }); }
				catch (error) { await route.fulfill({ status: 500, body: error instanceof Error ? error.message : String(error) }).catch(() => undefined); }
			};
			await context.route("**/*", async (route: any) => {
				const url = new URL(route.request().url());
				if (url.pathname === "/kept.json") return route.fulfill({ json: { codebases: kept, learning } });
				if (model && url.pathname === "/model") return scripted(route, () => model(route.request().postDataJSON()));
				if (indexer && url.pathname === "/indexer") return scripted(route, async () => JSON.stringify(await indexer(route.request().postDataJSON())));
				if (judge && url.pathname === "/judge") return scripted(route, async () => JSON.stringify(await judge(route.request().postDataJSON())));
				if (url.origin === server.url.origin) return route.continue();
				const answer = Object.entries(outside).find(([start]) => url.href.startsWith(start))?.[1](url);
				if (answer !== undefined) return route.fulfill({ json: answer, headers: { "Access-Control-Allow-Origin": "*" } });
				const request = route.request();
				const told = await forge?.(url.href, { method: request.method(), headers: request.headers(), ...(request.postData() === null ? {} : { body: request.postData() }) }) as Response | undefined;
				if (told) return route.fulfill({ status: told.status, headers: { ...Object.fromEntries(told.headers), "Access-Control-Allow-Origin": "*", "Access-Control-Expose-Headers": "*" }, body: Buffer.from(await told.arrayBuffer()) });
				problems.push(`asked for ${url.href}`);
				return route.abort();
			});
			const open = async (path: string, at: number): Promise<CodebaseVisit> => {
				const page = await context.newPage();
				page.setDefaultTimeout(15_000);
				page.setDefaultNavigationTimeout(LOADING);
				page.on("pageerror", (error: Error) => problems.push(error.message));
				page.on("console", (message: any) => { if (message.type() === "error" && !message.text().startsWith("Failed to load resource")) problems.push(message.text()); });
				await page.clock.install({ time: at });
				// Several visits begin at once, and a busy machine takes its time to load a page.
				await page.goto(new URL(path, server.url).href);
				// The page shows nothing until everything is kept, and going on before that would cut it short.
				await page.locator("main > *").first().waitFor({ timeout: LOADING });
				return {
					page, problems,
					async later(next, when) { await page.close(); return open(next, when); },
					progress: (key) => page.evaluate((key: string) => (window as unknown as { loadProgress(key: string): Promise<CodebaseProgress> }).loadProgress(key), key),
					sent: () => page.evaluate(() => (window as unknown as { sent?: string[] }).sent ?? []),
					courses: () => page.evaluate(() => (window as unknown as { loadCourses(): Promise<StoredCourse[]> }).loadCourses()),
					close: () => context.close(),
				};
			};
			return open(path, at);
		},
		async close() {
			await browser.close();
			await server.stop(true);
		},
	};
}
