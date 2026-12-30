import { createRequire } from "node:module";
import { resolve } from "node:path";
import type { PaperProgress } from "../../keating/papers/progress";

/** What an address outside the site gives back: a file, or something to be sent as JSON. */
type Reply = Uint8Array | object;

export interface PaperVisit {
	// Playwright belongs to another package of this repository, so its types are out of reach here.
	page: any;
	/** Everything the page asked for by itself since the visit began, in order. The files of the site itself are not in it. */
	asked: string[];
	/** What went wrong on the page, and every address that was asked for and not answered here. */
	problems: string[];
	/** Goes to an address of the site as if the reader had come back at a later time. What the browser keeps stays. */
	later(path: string, at: number): Promise<PaperVisit>;
	/** Lets time pass without waiting for it. */
	pass(ms: number): Promise<void>;
	/** What this device has written down about a paper. */
	progress(key: string): Promise<PaperProgress | undefined>;
	/** What went into the learner's own record, the last first. */
	answers(): Promise<Array<{ topic: string; question: string; score?: number; assisted?: boolean }>>;
	close(): Promise<void>;
}

export interface PaperVisitOptions {
	path: string;
	/** The time the visit begins at. The clock runs on from there. */
	at: number;
	/** Answers for addresses, on the site and outside it. Anything else is refused. */
	served: Record<string, Reply>;
	/** The reader has a key of their own on this device, so there is a tutor to talk to. */
	key?: boolean;
	viewport?: { width: number; height: number };
	/** What the reader set for themselves, as attributes of the page. */
	settings?: Record<string, string>;
	forcedColors?: "active";
}

export interface PaperSite {
	visit(options: PaperVisitOptions): Promise<PaperVisit>;
	close(): Promise<void>;
}

const LOADING = 60_000;
const MODULES = ["@huggingface/tokenizers", "@huggingface/transformers", "onnxruntime-web", "onnxruntime-web/webgpu", "onnxruntime-web/wasm", "virtual:keating-flue-runtime"];

/**
 * The pages for reading papers, built as they are for a visitor and opened in a
 * real browser. Nothing on them can reach the network. In place of the tutor,
 * which talks to a model, stands one line that asks for `/tutor` when it starts.
 */
export async function openPaperSite(): Promise<PaperSite> {
	const web = resolve(import.meta.dir, "../../..");
	const entry = resolve(web, "src/test/paper-site-fixture.tsx");
	const built = await Bun.build({
		entrypoints: [entry], target: "browser", splitting: true, publicPath: "/", naming: { entry: "app.[ext]", chunk: "[hash].[ext]", asset: "[hash].[ext]" },
		external: [...MODULES, "*?url", "*?raw", "*?worker", "/textures/*"], define: { "process.env.NODE_ENV": '"production"', "import.meta.env": "({})" },
		loader: { ".woff2": "file", ".png": "file", ".webp": "file", ".svg": "file", ".mp3": "file" },
		files: {
			[resolve(web, "src/components/papers/PaperTutor.tsx")]: `void fetch("/tutor"); export default () => <p>The tutor</p>;`,
			[entry]: `
				import "../base.css";
				import "../../styled-system/styles.css";
				import "../components/keating-kit.css";
				import "../learner-accessibility.css";
				import "../keating-type.css";
				import { createRoot } from "react-dom/client";
				import { createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from "@tanstack/react-router";
				import { getInitPromise, keatingStorage } from "../hooks/keating-storage";
				import { getAppStorage } from "../keating/app-storage";
				import { paperSearch } from "../keating/papers/address";
				import { loadProgress } from "../keating/papers/store";
				import { PaperPage, PaperReader } from "../pages/PaperReader";
				import { Papers } from "../pages/Papers";
				for (const [name, value] of Object.entries(window.reader.settings)) document.documentElement.setAttribute(name, value);
				await getInitPromise();
				if (window.reader.key) await getAppStorage().providerKeys.set("openai", "not-a-real-key");
				window.loadProgress = async (key) => (await loadProgress([key]))[0];
				window.loadAnswers = () => keatingStorage.getQuestionChecks();
				const root = createRootRoute({ component: Outlet });
				const routes = [
					createRoute({ getParentRoute: () => root, path: "/papers/", component: Papers }),
					createRoute({ getParentRoute: () => root, path: "/papers/$", validateSearch: paperSearch.parse, component: PaperPage }),
					createRoute({ getParentRoute: () => root, path: "/paper/read", validateSearch: paperSearch.parse, component: PaperReader }),
					createRoute({ getParentRoute: () => root, path: "/$", component: () => <p>Another page</p> }),
				];
				createRoot(document.querySelector("main")).render(<RouterProvider router={createRouter({ routeTree: root.addChildren(routes) })} />);
			`,
		},
	});
	if (!built.success) throw new AggregateError(built.logs, "The pages of papers did not build");
	const outputs = new Map(built.outputs.map((output) => [`/${output.path.replace(/^\.?\//, "")}`, output]));
	const styles = [...outputs.keys()].filter((path) => path.endsWith(".css")).map((path) => `<link rel="stylesheet" href="${path}">`).join("");
	const imports = JSON.stringify({ imports: Object.fromEntries(MODULES.map((name) => [name, "/nothing.js"])) });
	const script = (body: BodyInit) => new Response(body, { headers: { "Content-Type": "text/javascript" } });
	const server = Bun.serve({
		hostname: "127.0.0.1", port: 0,
		fetch(request) {
			const { pathname } = new URL(request.url);
			const output = outputs.get(pathname);
			if (output) return new Response(output);
			if (pathname === "/nothing.js") return script("export const env = {}, Tokenizer = undefined, pipeline = undefined; export default {};");
			if (pathname.startsWith("/pdfjs-dist/")) return script(Bun.file(resolve(web, "node_modules", pathname.slice(1))));
			if (/^\/(?:brand|textures)\//.test(pathname)) return new Response(Bun.file(resolve(web, "public", pathname.slice(1))));
			return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Keating</title><script type="importmap">${imports}</script>${styles}<main></main><script type="module" src="/app.js"></script></html>`, { headers: { "Content-Type": "text/html" } });
		},
	});
	const { chromium } = createRequire(resolve(web, "../spikes/flue-host/package.json"))("playwright");
	const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });

	return {
		async visit({ path, at, served, key = false, viewport = { width: 1280, height: 900 }, settings = {}, forcedColors }) {
			const context = await browser.newContext({ viewport, reducedMotion: "reduce", hasTouch: viewport.width < 500, ...(forcedColors ? { forcedColors } : {}) });
			await context.addInitScript((reader: object) => { Object.assign(window, { reader }); }, { key, settings });
			const [asked, problems]: [string[], string[]] = [[], []];
			await context.route("**/*", async (route: any) => {
				const request = route.request();
				const url = new URL(request.url());
				const own = url.origin === server.url.origin;
				if (own && (request.isNavigationRequest() || outputs.has(url.pathname) || /^\/(?:nothing\.js$|(?:brand|pdfjs-dist|textures)\/)/.test(url.pathname))) return route.continue();
				const name = own ? `${url.pathname}${url.search}` : url.href;
				asked.push(name);
				const reply = served[name];
				if (reply !== undefined) return route.fulfill({ headers: { "Access-Control-Allow-Origin": "*" }, ...(reply instanceof Uint8Array ? { contentType: "application/pdf", body: Buffer.from(reply) } : { json: reply }) });
				problems.push(`asked for ${name}`);
				return route.abort();
			});
			const open = async (path: string, at: number): Promise<PaperVisit> => {
				const page = await context.newPage();
				page.setDefaultTimeout(20_000);
				page.setDefaultNavigationTimeout(LOADING);
				page.on("pageerror", (error: Error) => problems.push(error.message));
				page.on("console", (message: any) => { if (message.type() === "error" && !message.text().startsWith("Failed to load resource")) problems.push(message.text()); });
				await page.clock.install({ time: at });
				await page.goto(new URL(path, server.url).href);
				await page.locator("main > *").first().waitFor({ timeout: LOADING });
				return {
					page, asked, problems,
					async later(next, when) { await page.close(); return open(next, when); },
					pass: (ms) => page.clock.runFor(ms),
					progress: (key) => page.evaluate((key: string) => (window as unknown as { loadProgress(key: string): Promise<PaperProgress | undefined> }).loadProgress(key), key),
					answers: () => page.evaluate(() => (window as unknown as { loadAnswers(): ReturnType<PaperVisit["answers"]> }).loadAnswers()),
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
