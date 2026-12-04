/**
 * What leaves through `/ingest`, and what comes back. Everything is read from the registered Nitro and
 * Vite configuration, so this file also runs against a tree that proxies in some other way.
 */
import { afterEach, beforeAll, describe, expect, it, spyOn } from "bun:test";
import { createServer as createHttpServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { gzipSync } from "node:zlib";
import { H3, type EventHandler } from "h3";
import { routeRules } from "h3/rules";
import { proxy } from "h3/rules/proxy";
import { createServer as createViteServer, type ProxyOptions } from "vite";
import config from "../../nitro.config";

const APP = "https://chat.keating.help";
const TOKEN = "fixture-invite-token";
const INVITE = `${APP}/rooms/join/${TOKEN}?from=email`;

/** One path behind each of the six upstreams. */
const PATHS = [
	["POST", "/ingest", "https://us.i.posthog.com"],
	["POST", "/ingest/e/?ip=0&compression=gzip-js", "https://us.i.posthog.com/e/?ip=0&compression=gzip-js"],
	["GET", "/ingest/array", "https://us-assets.i.posthog.com/array"],
	["GET", "/ingest/array/phc_fixture/config.js", "https://us-assets.i.posthog.com/array/phc_fixture/config.js"],
	["GET", "/ingest/static", "https://us-assets.i.posthog.com/static"],
	["GET", "/ingest/static/web-vitals.js?v=1", "https://us-assets.i.posthog.com/static/web-vitals.js?v=1"],
] as const;

/** Allowed to leave, with the value expected upstream. */
const FORWARDED: Record<string, string> = {
	accept: "*/*",
	"content-encoding": "gzip",
	"content-type": "text/plain",
	"user-agent": "fixture-agent",
	forwarded: "for=203.0.113.7",
	"x-forwarded-for": "203.0.113.7, 10.0.0.1",
	"x-real-ip": "203.0.113.7",
	"cf-connecting-ip": "203.0.113.7",
	"true-client-ip": "203.0.113.7",
	"x-client-ip": "203.0.113.7",
};

/** Must stay on this origin. `accept-encoding` is the server fetch's own business. */
const WITHHELD: Record<string, string> = {
	"accept-encoding": "gzip, deflate, br, zstd",
	"accept-language": "en-CA",
	"cache-control": "no-cache",
	pragma: "no-cache",
	"if-none-match": '"fixture"',
	range: "bytes=0-10",
	"sec-ch-ua": '"Chromium"',
	"sec-fetch-site": "same-origin",
	"x-forwarded-host": "chat.keating.help",
	"x-forwarded-proto": "https",
	"x-csrf-token": "fixture-csrf",
	"x-api-key": "fixture-key",
	"x-target-url": INVITE,
	"x-keating-session": TOKEN,
	dpop: "fixture-proof",
	traceparent: "00-fixture",
};

const SIGNED_IN: Record<string, string> = {
	cookie: `keating_course_session=${"a".repeat(64)}; ph_fixture_posthog=${TOKEN}`,
	authorization: "DPoP fixture-access-token",
};
const SIGNED_OUT: Record<string, string> = { cookie: `ph_fixture_posthog=${TOKEN}; theme=dark` };

/** Headers a host could use to change how the browser treats this origin, and some it just has no use for. */
const REFUSED: ReadonlyArray<[string, string]> = [
	["set-cookie", "upstream_a=1; Path=/"],
	["set-cookie", "keating_course_session=planted; Path=/; HttpOnly"],
	["clear-site-data", '"cache", "cookies", "storage"'],
	["content-security-policy", "default-src 'none'"],
	["content-security-policy-report-only", "default-src 'none'; report-uri https://reports.example"],
	["service-worker-allowed", "/"],
	["access-control-allow-origin", "https://elsewhere.example"],
	["access-control-allow-credentials", "true"],
	["access-control-allow-headers", "authorization"],
	["access-control-allow-methods", "DELETE"],
	["access-control-expose-headers", "authorization"],
	["access-control-max-age", "86400"],
	["strict-transport-security", "max-age=63072000; includeSubDomains; preload"],
	["permissions-policy", "microphone=()"],
	["link", "<https://elsewhere.example/x.js>; rel=preload; as=script"],
	["refresh", "0; url=https://elsewhere.example/"],
	["location", "https://elsewhere.example/"],
	["content-location", "https://elsewhere.example/"],
	["content-disposition", "attachment; filename=update.exe"],
	["cross-origin-opener-policy", "same-origin"],
	["cross-origin-embedder-policy", "require-corp"],
	["cross-origin-resource-policy", "cross-origin"],
	["x-frame-options", "ALLOWALL"],
	["origin-agent-cluster", "?1"],
	["alt-svc", 'h3=":443"; ma=86400'],
	["nel", '{"report_to":"x","max_age":86400}'],
	["report-to", '{"group":"x","max_age":86400,"endpoints":[{"url":"https://reports.example"}]}'],
	["reporting-endpoints", 'default="https://reports.example"'],
	["timing-allow-origin", "*"],
	["referrer-policy", "unsafe-url"],
	["accept-ch", "sec-ch-ua-full-version-list"],
	["www-authenticate", 'Basic realm="Keating"'],
	["sourcemap", "https://elsewhere.example/x.map"],
	["server-timing", "db;dur=1"],
	["cdn-cache-control", "max-age=31536000"],
	["x-upstream", "unlisted"],
];
const REFUSED_NAMES = [...new Set(REFUSED.map(([name]) => name))];

/** What a response may keep. `content-encoding` and `content-length` depend on who decodes the body. */
const KEPT: Record<string, string> = {
	"content-type": "application/json",
	"x-content-type-options": "nosniff",
	age: "5",
	"cache-control": "public, max-age=60",
	etag: '"abc"',
	expires: "Fri, 04 Dec 2026 13:00:00 GMT",
	"last-modified": "Fri, 04 Dec 2026 11:00:00 GMT",
	vary: "Accept-Encoding",
	"retry-after": "7",
};
const upstreamHeaders = () => new Headers([...REFUSED, ...Object.entries(KEPT)] as Array<[string, string]>);

describe("the production /ingest proxy", () => {
	let app: H3;
	beforeAll(async () => {
		const rules = Object.fromEntries(Object.entries(config.routeRules ?? {}).filter(([path]) => path.startsWith("/ingest")));
		app = new H3().use(routeRules(rules, { handlers: { proxy } }));
		for (const handler of config.handlers ?? []) {
			if (!handler.route?.startsWith("/ingest")) continue;
			const module = (await import(`../../${handler.handler}`)) as { default: EventHandler };
			app.all(handler.route, module.default);
		}
	});

	const forward = async (method: string, path: string, headers: Record<string, string>) => {
		const upstream = spyOn(globalThis, "fetch").mockImplementation((async () => new Response("{}", { headers: upstreamHeaders() })) as unknown as typeof fetch);
		try {
			const response = await app.request(`${APP}${path}`, { method, headers, ...(method === "POST" ? { body: "{}" } : {}) });
			expect(upstream).toHaveBeenCalledTimes(1);
			const [url, init] = upstream.mock.calls[0]!;
			return { response, url: String(url), headers: Object.fromEntries(new Headers(init?.headers)) };
		} finally {
			upstream.mockRestore();
		}
	};

	for (const [account, session] of [["signed out", SIGNED_OUT], ["signed in", SIGNED_IN]] as const) {
		it.each(PATHS)(`${account}: %s %s sends only allow-listed headers`, async (method, path, target) => {
			const sent = await forward(method, path, { ...FORWARDED, ...WITHHELD, ...session, origin: APP, referer: INVITE });
			expect(sent.url).toBe(target);
			expect(Object.keys(sent.headers).sort()).toEqual([...Object.keys(FORWARDED), "origin", "referer"].sort());
			expect(sent.headers).toEqual({ ...FORWARDED, origin: APP, referer: `${APP}/` });
			expect(JSON.stringify([sent.url, sent.headers])).not.toContain(TOKEN);
		});

		it.each(PATHS)(`${account}: %s %s relays only allow-listed response headers`, async (method, path) => {
			const { response } = await forward(method, path, { ...session, referer: INVITE });
			expect(response.status).toBe(200);
			expect(REFUSED_NAMES.filter(name => response.headers.has(name))).toEqual([]);
			expect(Object.fromEntries(response.headers)).toEqual(KEPT);
		});
	}

	it("cuts Origin and Referer to an origin, and drops what has none", async () => {
		const cut = await forward("GET", "/ingest/array/phc_fixture/config", { referer: `${APP}/s/${TOKEN}#${TOKEN}`, origin: `${APP}/courses/join/${TOKEN}` });
		expect(cut.headers).toEqual({ origin: APP, referer: `${APP}/` });
		for (const value of ["null", "not a url", `/rooms/join/${TOKEN}`, "data:text/plain,x"]) {
			const dropped = await forward("GET", "/ingest/array/phc_fixture/config", { referer: value, origin: value });
			expect(dropped.headers).toEqual({});
		}
	});

	it.each([301, 302, 307, 308])("relays no redirect target from a %i, on another host or this one", async (status) => {
		for (const location of ["https://elsewhere.example/x", "//elsewhere.example/x", "https://us.i.posthog.com/api/x", "/api/x"]) {
			const upstream = spyOn(globalThis, "fetch").mockImplementation((async () => new Response(null, { status, headers: { location } })) as unknown as typeof fetch);
			try {
				const response = await app.request(`${APP}/ingest/e/`);
				expect(response.status).toBe(status);
				expect(response.headers.get("location")).toBeNull();
			} finally {
				upstream.mockRestore();
			}
		}
	});

	it("keeps the request body and its length", async () => {
		const upstream = spyOn(globalThis, "fetch").mockImplementation((async () => new Response("{}")) as unknown as typeof fetch);
		try {
			await app.request(`${APP}/ingest/e/`, { method: "POST", headers: { "content-type": "text/plain", "content-length": "11" }, body: "hello-world" });
			const [, init] = upstream.mock.calls[0]!;
			expect(new Headers(init?.headers).get("content-length")).toBe("11");
			expect(await new Response(init?.body).text()).toBe("hello-world");
		} finally {
			upstream.mockRestore();
		}
	});

	it.each(["/ingest/static/..%2f..%2fe", "/ingest/array/%2e%2e%2f%2e%2e%2fe"])("still refuses a tail that escapes its upstream: %s", async (path) => {
		const upstream = spyOn(globalThis, "fetch").mockImplementation((async () => new Response("{}")) as unknown as typeof fetch);
		try {
			expect((await app.request(`${APP}${path}`)).status).toBe(400);
			expect(upstream).not.toHaveBeenCalled();
		} finally {
			upstream.mockRestore();
		}
	});
});

describe("the Vite dev /ingest proxy", () => {
	const closers: Array<() => unknown> = [];
	afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); });
	const listen = async (server: Server) => {
		await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
		closers.push(() => { server.closeAllConnections(); server.close(); });
		return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	};

	it("filters request and response headers on each entry, and passes a gzip body through", async () => {
		const seen: IncomingHttpHeaders[] = [];
		const body = gzipSync("ok");
		const target = await listen(createHttpServer((request, response) => {
			seen.push(request.headers);
			for (const name of REFUSED_NAMES) response.setHeader(name, REFUSED.filter(([n]) => n === name).map(([, value]) => value));
			for (const [name, value] of Object.entries(KEPT)) response.setHeader(name, value);
			response.setHeader("content-encoding", "gzip");
			response.setHeader("content-length", body.length);
			request.resume().on("end", () => response.end(body));
		}));
		// Not a literal specifier: the typecheck does not cover vite.config.ts.
		const specifier = "../../vite.config";
		const dev = ((await import(specifier)) as { default: { server: { proxy: Record<string, ProxyOptions> } } }).default.server.proxy;
		const entries = Object.entries(dev).filter(([path]) => path.startsWith("/ingest"));
		expect(entries.map(([path]) => path)).toEqual(["/ingest/static", "/ingest/array", "/ingest"]);
		const vite = await createViteServer({
			configFile: false,
			root: tmpdir(),
			logLevel: "silent",
			optimizeDeps: { noDiscovery: true, include: [] },
			server: { middlewareMode: true, hmr: false, watch: null, proxy: Object.fromEntries(entries.map(([path, entry]) => [path, { ...entry, target }])) },
		});
		closers.push(() => vite.close());
		const origin = await listen(createHttpServer(vite.middlewares));
		const allowed = { ...FORWARDED, "accept-encoding": "gzip, br" };

		for (const [path] of entries) {
			const response = await fetch(`${origin}${path}/x`, {
				method: "POST",
				headers: { ...WITHHELD, ...SIGNED_IN, ...allowed, origin: APP, referer: INVITE },
				body: "hello",
			});
			expect(await response.text()).toBe("ok");
			expect(REFUSED_NAMES.filter(name => response.headers.has(name))).toEqual([]);
			// `date`, `connection` and `keep-alive` are this server's own.
			const { date, connection: _, "keep-alive": __, ...relayed } = Object.fromEntries(response.headers);
			expect(relayed).toEqual({ ...KEPT, "content-encoding": "gzip", "content-length": String(body.length) });
			const { host, connection, "content-length": length, ...headers } = seen.at(-1)!;
			expect(host).toBe(new URL(target).host);
			expect(length).toBe("5");
			expect(headers).toEqual({ ...allowed, origin: APP, referer: `${APP}/` });
		}
		expect(seen).toHaveLength(entries.length);
	});
});
