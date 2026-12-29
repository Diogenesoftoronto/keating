// Stands in for Keating's web server when the app is tested. The app starts it like the real one.
// Its page runs the checks in one of the files beside this one and reports what it found; the test reads that.
import { readFileSync } from "node:fs";
import { createServer } from "node:http";

const { NITRO_HOST: host, NITRO_PORT: port, KEATING_TEST_PAGE: name = "window" } = process.env;
if (process.env.KEATING_TEST_SERVER === "fails") throw new Error("The test wants no server.");
const file = (name) => readFileSync(new URL(name, import.meta.url), "utf8");
const page = (body) => `<!doctype html><meta charset="utf-8"><title>Keating</title>${body}`;
const reports = {};
/** What a test wants run in the page of remote.js, and who waits for what comes of it. */
const orders = [];
const results = new Map();
let pageWaits;
function hand() {
	if (pageWaits && orders.length > 0) pageWaits.end(JSON.stringify(orders.shift()));
	else return;
	pageWaits = undefined;
}
/** Every document that somebody asked the other origin for. There must be none. */
const strangers = [];

const other = createServer((request, response) => {
	strangers.push(request.url);
	response.setHeader("content-type", "text/html");
	response.end(page(`<script>${file("hostile.js")}</script>`));
});
await new Promise((resolve) => other.listen(0, host, resolve));

const routes = {
	"/api/courses/session": () => ["application/json", "{}"],
	"/chat": () => ["text/html", page(`<body style="font:1rem system-ui"><h1>The page is here</h1><script type="module" src="/${name}.js"></script>`)],
	"/hostile": () => ["text/html", page(`<script>${file("hostile.js")}</script>`)],
	[`/${name}.js`]: () => ["text/javascript", file(`${name}.js`)],
	"/checks.js": () => ["text/javascript", file("checks.js")],
	"/other.js": () => ["text/javascript", `export const other = "http://${host}:${other.address().port}";\nexport const hostile = ${JSON.stringify(file("hostile.js"))};`],
	"/environment": () => ["application/json", JSON.stringify(process.env)],
	"/reports": () => ["application/json", JSON.stringify({ ...reports, strangers })],
};
createServer(async (request, response) => {
	const { pathname } = new URL(request.url, "http://localhost");
	if (request.method === "POST") {
		let text = "";
		for await (const part of request) text += part;
		if (pathname === "/run") {
			const id = `order-${results.size}-${Date.now()}`;
			orders.push({ id, code: text });
			results.set(id, response);
			return hand();
		}
		if (pathname === "/answer") {
			results.get(JSON.parse(text).id)?.end(text);
			return response.end();
		}
		reports[pathname.slice(1)] = JSON.parse(text);
		return response.end();
	}
	if (pathname === "/order") {
		pageWaits = response;
		return hand();
	}
	if (pathname === "/away") return response.writeHead(302, { location: "https://example.org/redirected" }).end();
	if (pathname === "/elsewhere") return response.writeHead(302, { location: `http://${host}:${other.address().port}/sent-on` }).end();
	if (pathname === "/file") return response.writeHead(200, { "content-disposition": "attachment; filename=notes.txt" }).end("Tides");
	const [type, body] = routes[pathname]?.() ?? [];
	if (!type) return response.writeHead(404).end();
	response.setHeader("content-type", type);
	response.end(body);
}).listen(Number(port), host);
