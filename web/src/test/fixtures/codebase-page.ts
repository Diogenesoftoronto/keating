import { createRequire } from "node:module";
import { resolve } from "node:path";
import type { CodebaseStory } from "../../../../shared/codebase/index.js";
import type { CodebaseProgress } from "../../keating/codebase/progress";
import type { SavedCodebase } from "../../keating/codebase/store";

/** What a browser holds of a repository somebody opened in it before. */
export interface Kept {
	codebase: SavedCodebase;
	texts: Record<string, string>;
	story?: CodebaseStory;
	progress?: CodebaseProgress;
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
	close(): Promise<void>;
}

export interface VisitOptions {
	path: string;
	/** The time the visit begins at. The clock runs on from there. */
	at: number;
	kept: Kept[];
	/** Answers for addresses outside the site, by their start. Anything else outside is refused. */
	outside?: Record<string, (url: URL) => unknown>;
	viewport?: { width: number; height: number };
}

export interface CodebaseSite {
	visit(options: VisitOptions): Promise<CodebaseVisit>;
	close(): Promise<void>;
}

const MODULES = ["@huggingface/tokenizers", "@huggingface/transformers", "onnxruntime-web", "onnxruntime-web/webgpu", "onnxruntime-web/wasm"];

/**
 * The pages for learning a codebase, built as they are for a visitor and opened
 * in a real browser. Only the tutor is left out, because it talks to a model.
 */
export async function openCodebaseSite(): Promise<CodebaseSite> {
	const web = resolve(import.meta.dir, "../../..");
	const entry = resolve(web, "src/test/codebase-site-fixture.tsx");
	const built = await Bun.build({
		entrypoints: [entry], target: "browser", splitting: true, publicPath: "/", naming: { entry: "app.[ext]", chunk: "[hash].[ext]", asset: "[hash].[ext]" },
		external: [...MODULES, "*?url", "*?raw", "*?worker", "/textures/*"], define: { "process.env.NODE_ENV": '"production"', "import.meta.env": "({})" },
		loader: { ".woff2": "file", ".png": "file", ".webp": "file", ".svg": "file", ".mp3": "file" },
		files: {
			[resolve(web, "src/components/codebase/CodeTutor.tsx")]: "export default () => <p>The tutor</p>;",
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
				import { codebaseSearch } from "../keating/codebase/address";
				import { listCodebases, loadProgress, saveCodebase, saveProgress, saveStory, saveTexts, snapshotId } from "../keating/codebase/store";
				if (!(await listCodebases()).length) for (const { codebase, texts, story, progress } of await (await fetch("/kept.json")).json()) {
					await saveCodebase(codebase);
					await saveTexts(snapshotId(codebase.repo), Object.entries(texts));
					if (story) await saveStory(codebase.key, story);
					if (progress) await saveProgress(progress);
				}
				window.loadProgress = loadProgress;
				const root = createRootRoute({ component: Outlet });
				const routes = [
					createRoute({ getParentRoute: () => root, path: "/code/", component: Codebases }),
					createRoute({ getParentRoute: () => root, path: "/code/$", validateSearch: codebaseSearch.parse, component: CodebaseWorkspace }),
					createRoute({ getParentRoute: () => root, path: "/$", component: () => <p>Another page</p> }),
				];
				createRoot(document.querySelector("main")).render(<RouterProvider router={createRouter({ routeTree: root.addChildren(routes) })} />);
			`,
		},
	});
	if (!built.success) throw new AggregateError(built.logs, "The codebase pages did not build");
	const outputs = new Map(built.outputs.map((output) => [`/${output.path.replace(/^\.?\//, "")}`, output]));
	const styles = [...outputs.keys()].filter((path) => path.endsWith(".css")).map((path) => `<link rel="stylesheet" href="${path}">`).join("");
	const imports = JSON.stringify({ imports: Object.fromEntries(MODULES.map((name) => [name, "/nothing.js"])) });
	const server = Bun.serve({
		hostname: "127.0.0.1", port: 0,
		fetch(request) {
			const { pathname } = new URL(request.url);
			const output = outputs.get(pathname);
			if (output) return new Response(output);
			if (pathname === "/nothing.js") return new Response("export const env = {}, Tokenizer = undefined, pipeline = undefined; export default {};", { headers: { "Content-Type": "text/javascript" } });
			// Nothing has been prepared for this site.
			if (/\.\w+$/.test(pathname)) return new Response(null, { status: 404 });
			return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Keating</title><script type="importmap">${imports}</script>${styles}<main></main><script type="module" src="/app.js"></script></html>`, { headers: { "Content-Type": "text/html" } });
		},
	});
	const { chromium } = createRequire(resolve(web, "../spikes/flue-host/package.json"))("playwright");
	const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });

	return {
		async visit({ path, at, kept, outside = {}, viewport = { width: 1280, height: 900 } }) {
			const context = await browser.newContext({ viewport, reducedMotion: "reduce" });
			const problems: string[] = [];
			await context.route("**/*", async (route: any) => {
				const url = new URL(route.request().url());
				if (url.pathname === "/kept.json") return route.fulfill({ json: kept });
				if (url.origin === server.url.origin) return route.continue();
				const answer = Object.entries(outside).find(([start]) => url.href.startsWith(start))?.[1](url);
				if (answer !== undefined) return route.fulfill({ json: answer, headers: { "Access-Control-Allow-Origin": "*" } });
				problems.push(`asked for ${url.href}`);
				return route.abort();
			});
			const open = async (path: string, at: number): Promise<CodebaseVisit> => {
				const page = await context.newPage();
				page.setDefaultTimeout(10_000);
				page.on("pageerror", (error: Error) => problems.push(error.message));
				page.on("console", (message: any) => { if (message.type() === "error" && !message.text().startsWith("Failed to load resource")) problems.push(message.text()); });
				await page.clock.install({ time: at });
				await page.goto(new URL(path, server.url).href);
				// The page shows nothing until everything is kept, and going on before that would cut it short.
				await page.locator("main > *").first().waitFor();
				return {
					page, problems,
					async later(next, when) { await page.close(); return open(next, when); },
					progress: (key) => page.evaluate((key: string) => (window as unknown as { loadProgress(key: string): Promise<CodebaseProgress> }).loadProgress(key), key),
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
