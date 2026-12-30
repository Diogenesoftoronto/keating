import { createRequire } from "node:module";
import { resolve } from "node:path";

/**
 * Builds `source` as if it were a module beside the tests and opens it in a browser, on a page with one empty
 * `main`. The page has an origin of its own, for storage, and nothing on it can reach the network. `files` stand in for
 * modules, by their path under `src`, and `device` describes the window.
 */
export async function openBrowserPage(name: string, source: string, { files = {}, device = {} }: { files?: Record<string, string>; device?: object } = {}) {
	const entry = resolve(import.meta.dir, "..", `${name}-fixture.tsx`);
	const stands = Object.fromEntries(Object.entries(files).map(([path, contents]) => [resolve(import.meta.dir, "../..", path), contents]));
	const built = await Bun.build({
		entrypoints: [entry], target: "browser", files: { ...stands, [entry]: source },
		external: ["@huggingface/transformers", "onnxruntime-web/*", "/textures/*", "/games/*"],
		define: { "process.env.NODE_ENV": '"production"', "import.meta.env": "{}" },
		plugins: [{ name: "raw-text", setup(build) {
			build.onResolve({ filter: /\?raw$/ }, ({ path, importer }) => ({ path: resolve(importer, "..", path.slice(0, -"?raw".length)), namespace: "raw-text" }));
			build.onLoad({ filter: /.*/, namespace: "raw-text" }, async ({ path }) => ({ loader: "text", contents: await Bun.file(path).text() }));
		} }, { name: "addresses", setup(build) {
			// Files that Vite would serve beside the page. Nothing here fetches them.
			build.onResolve({ filter: /\?url$/ }, ({ path }) => ({ path, namespace: "address" }));
			build.onLoad({ filter: /./, namespace: "address" }, () => ({ contents: 'export default ""', loader: "js" }));
		} }],
	});
	if (!built.success) throw new AggregateError(built.logs, `The ${name} fixture did not build`);
	const output = (extension: string) => built.outputs.find(file => file.path.endsWith(extension))?.text() ?? "";
	const [script, style] = await Promise.all([output(".js"), output(".css")]);
	const { chromium } = createRequire(resolve(import.meta.dir, "../../../../spikes/flue-host/package.json"))("playwright");
	const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
	const page = await browser.newPage(device);
	const errors: string[] = [];
	page.on("pageerror", (error: Error) => errors.push(error.message));
	await page.route("**/*", (route: { abort(): Promise<void> }) => route.abort());
	await page.route("http://localhost/", (route: { fulfill(reply: object): Promise<void> }) => route.fulfill({ contentType: "text/html", body: `<!doctype html><meta name="viewport" content="width=device-width"><main></main>` }));
	await page.goto("http://localhost/");
	if (style) await page.addStyleTag({ content: style });
	await page.addScriptTag({ type: "module", content: script });
	return { page, errors, close: (): Promise<void> => browser.close() };
}
