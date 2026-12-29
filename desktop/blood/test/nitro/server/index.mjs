// Stands in for Keating's web server when the window is tested. The app starts it like the real one.
// Its page runs the checks in page.js and reports what it found; the test reads the reports.
import { readFileSync } from "node:fs";
import { createServer } from "node:http";

const { NITRO_HOST: host, NITRO_PORT: port } = process.env;
if (process.env.KEATING_TEST_SERVER === "fails") throw new Error("The test wants no server.");
const file = (name) => readFileSync(new URL(name, import.meta.url), "utf8");
const page = (body) => `<!doctype html><meta charset="utf-8"><title>Keating</title>${body}`;
const reports = {};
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
	"/chat": () => ["text/html", page(`<body style="font:1rem system-ui"><h1>The page is here</h1><script type="module" src="/page.js"></script>`)],
	"/hostile": () => ["text/html", page(`<script>${file("hostile.js")}</script>`)],
	"/page.js": () => ["text/javascript", `const other = "http://${host}:${other.address().port}";\nconst hostile = ${JSON.stringify(file("hostile.js"))};\n${file("page.js")}`],
	"/environment": () => ["application/json", JSON.stringify(process.env)],
	"/reports": () => ["application/json", JSON.stringify({ ...reports, strangers })],
};
createServer(async (request, response) => {
	const { pathname } = new URL(request.url, "http://localhost");
	if (request.method === "POST") {
		let text = "";
		for await (const part of request) text += part;
		reports[pathname.slice(1)] = JSON.parse(text);
		return response.end();
	}
	if (pathname === "/away") return response.writeHead(302, { location: "https://example.org/redirected" }).end();
	if (pathname === "/elsewhere") return response.writeHead(302, { location: `http://${host}:${other.address().port}/sent-on` }).end();
	if (pathname === "/file") return response.writeHead(200, { "content-disposition": "attachment; filename=notes.txt" }).end("Tides");
	const [type, body] = routes[pathname]?.() ?? [];
	if (!type) return response.writeHead(404).end();
	response.setHeader("content-type", type);
	response.end(body);
}).listen(Number(port), host);
