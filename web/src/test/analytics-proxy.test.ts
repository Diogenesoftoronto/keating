/**
 * What leaves through `/ingest`, and what comes back. Everything is read from the registered Nitro and
 * Vite configuration, so this file also runs against a tree that proxies in some other way.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, setSystemTime, spyOn } from "bun:test";
import { createServer as createHttpServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { gzipSync } from "node:zlib";
import { H3, type EventHandler } from "h3";
import { routeRules } from "h3/rules";
import { proxy } from "h3/rules/proxy";
import { createServer as createViteServer, type ProxyOptions } from "vite";
import config, { teachingReportRouteRules } from "../../nitro.config";
import { KEPT, REFUSED, REFUSED_NAMES } from "./fixtures/ingest-response";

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
};

/** The learner's address: withheld, so PostHog neither stores nor geolocates it (it sees this server's address). */
const CLIENT_ADDRESS: Record<string, string> = {
	forwarded: "for=203.0.113.7",
	"x-forwarded-for": "203.0.113.7, 10.0.0.1",
	"x-real-ip": "203.0.113.7",
	"cf-connecting-ip": "203.0.113.7",
	"true-client-ip": "203.0.113.7",
	"x-client-ip": "203.0.113.7",
};
const ADDRESS = "203.0.113.7";
/** Header names reach the server in whatever case the client or an edge proxy wrote them. */
const SPELLINGS = [
	["lower case", (name: string) => name],
	["upper case", (name: string) => name.toUpperCase()],
	["title case", (name: string) => name.replace(/(^|-)([a-z])/g, (_, dash: string, letter: string) => dash + letter.toUpperCase())],
] as const;
const spelled = (spell: (name: string) => string) => Object.fromEntries(Object.entries(CLIENT_ADDRESS).map(([name, value]) => [spell(name), value]));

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
	...CLIENT_ADDRESS,
};

const SIGNED_IN: Record<string, string> = {
	cookie: `keating_course_session=${"a".repeat(64)}; ph_fixture_posthog=${TOKEN}`,
	authorization: "DPoP fixture-access-token",
};
const SIGNED_OUT: Record<string, string> = { cookie: `ph_fixture_posthog=${TOKEN}; theme=dark` };

const upstreamHeaders = () => new Headers([...REFUSED, ...Object.entries(KEPT)] as Array<[string, string]>);

describe("the production /ingest proxy", () => {
	let app: H3;
	let resetRedirectLog: (() => void) | undefined;
	let limiterModule: { resetAnalyticsRedirectLogForTests?: () => void } | undefined;
	beforeEach(() => resetRedirectLog?.());
	beforeAll(async () => {
		// Not a literal specifier, and optional: this file also runs against a tree with no limiter, where
		// "the redirect limiter exports its reset for tests" fails on purpose and the rest still run.
		const limiter = "../../server/utils/analytics-proxy";
		limiterModule = (await import(limiter).catch(() => undefined)) as { resetAnalyticsRedirectLogForTests?: () => void } | undefined;
		resetRedirectLog = limiterModule?.resetAnalyticsRedirectLogForTests;
		const rules = Object.fromEntries(Object.entries(config.routeRules ?? {}).filter(([path]) => path.startsWith("/ingest")));
		app = new H3().use(routeRules(rules, { handlers: { proxy } }));
		for (const handler of config.handlers ?? []) {
			if (!handler.route?.startsWith("/ingest")) continue;
			const module = (await import(`../../${handler.handler}`)) as { default: EventHandler };
			app.all(handler.route, module.default);
		}
	});

	const forward = async (method: string, path: string, headers: Record<string, string>, answer: () => Response = () => new Response("{}", { headers: upstreamHeaders() })) => {
		const upstream = spyOn(globalThis, "fetch").mockImplementation((async () => answer()) as unknown as typeof fetch);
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

		it.each(PATHS)(`${account}: %s %s sends no client address header, in any letter case`, async (method, path) => {
			for (const [, spell] of SPELLINGS) {
				const sent = await forward(method, path, { ...FORWARDED, ...spelled(spell), ...session, origin: APP });
				expect(Object.keys(sent.headers).filter(name => name.toLowerCase() in CLIENT_ADDRESS)).toEqual([]);
				expect(JSON.stringify(sent.headers)).not.toContain(ADDRESS);
				expect(sent.headers).toEqual({ ...FORWARDED, origin: APP });
			}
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

	it.each(PATHS)("%s %s relays the upstream body and status unchanged", async (method, path) => {
		const body = new Uint8Array([123, 34, 0, 1, 127, 128, 254, 255, 34, 125]);
		for (const status of [200, 503]) {
			const { response } = await forward(method, path, {}, () => new Response(body, { status, headers: upstreamHeaders() }));
			expect(response.status).toBe(status);
			expect(new Uint8Array(await response.arrayBuffer())).toEqual(body);
		}
	});

	const warnings = async (status: number, target: string) => {
		const warn = spyOn(console, "warn").mockImplementation(() => {});
		try {
			await forward("GET", target, { ...SIGNED_IN, referer: INVITE }, () => new Response(null, { status, headers: { location: `https://elsewhere.example/${TOKEN}?q=${TOKEN}` } }));
			return warn.mock.calls;
		} finally {
			warn.mockRestore();
		}
	};

	it.each([301, 302, 303, 307, 308])("logs a %i from upstream, by status and path alone", async (status) => {
		expect(await warnings(status, `/ingest/e/s${status}?ip=0&token=${TOKEN}`)).toEqual([[`[ingest] upstream ${status} for /ingest/e/s${status}`]]);
	});

	it("logs an encoded %3F as part of the path", async () => {
		expect(await warnings(302, "/ingest/e/q%3Fcode=synthetic?ip=0")).toEqual([["[ingest] upstream 302 for /ingest/e/q%3Fcode=synthetic"]]);
	});

	const redirected = async (paths: string[]) => {
		const lines: unknown[] = [];
		for (const path of paths) lines.push(...(await warnings(302, path)).map(([line]) => line));
		return lines;
	};

	// The tests below share the limiter's state; without its reset they fail later on leftover entries,
	// so a missing or renamed export is named here as the cause. Keep this test first among the limiter
	// tests, so its failure is the first one reported.
	it("the redirect limiter exports its reset for tests", () => {
		expect(limiterModule, "web/server/utils/analytics-proxy did not load").toBeDefined();
		expect(typeof limiterModule?.resetAnalyticsRedirectLogForTests, "resetAnalyticsRedirectLogForTests is missing or renamed").toBe("function");
	});

	/** The limiter's clock, which is not the wall clock. */
	const withClock = async (run: (at: (ms: number) => void) => Promise<void>) => {
		const clock = spyOn(performance, "now").mockReturnValue(1_000);
		try {
			await run(ms => { clock.mockReturnValue(1_000 + ms); });
		} finally {
			clock.mockRestore();
		}
	};
	const line = (path: string) => `[ingest] upstream 302 for ${path}`;

	it("logs one line per path per minute, and counts the ones it held back", () => withClock(async (at) => {
		expect(await redirected(["/ingest/limit/a", "/ingest/limit/a?x=1", "/ingest/limit/b", "/ingest/limit/a"])).toEqual([line("/ingest/limit/a"), line("/ingest/limit/b")]);
		at(59_999);
		expect(await redirected(["/ingest/limit/a"])).toEqual([]);
		at(60_000);
		expect(await redirected(["/ingest/limit/a", "/ingest/limit/b"])).toEqual([`${line("/ingest/limit/a")} (3 more not logged)`, line("/ingest/limit/b")]);
	}));

	// Only performance.now() moves the limit: a wall-clock step forward does not release it early, and a step
	// back does not hold it longer. A limiter timed with Date.now() fails the first expectation after a step.
	it("times the limit by elapsed time, whichever way the wall clock steps", () => withClock(async (at) => {
		try {
			setSystemTime(Date.parse("2027-01-01T00:00:00Z"));
			expect(await redirected(["/ingest/clock"])).toEqual([line("/ingest/clock")]);
			setSystemTime(Date.parse("2027-01-01T01:00:00Z"));
			at(1_000);
			// An hour later on the wall clock, one second elapsed.
			expect(await redirected(["/ingest/clock"])).toEqual([]);
			setSystemTime(Date.parse("2026-12-01T00:00:00Z"));
			at(60_000);
			// A month earlier on the wall clock, a minute elapsed.
			expect(await redirected(["/ingest/clock"])).toEqual([`${line("/ingest/clock")} (1 more not logged)`]);
		} finally {
			setSystemTime();
		}
	}));

	it("prints the held-back count of a path that stopped redirecting, once", () => withClock(async (at) => {
		await redirected(["/ingest/gone", "/ingest/gone", "/ingest/gone"]);
		at(59_999);
		expect(await redirected(["/ingest/early"])).toEqual([line("/ingest/early")]);
		at(60_000);
		expect(await redirected(["/ingest/later"])).toEqual(["[ingest] upstream redirects for /ingest/gone: 2 more not logged", line("/ingest/later")]);
		at(120_000);
		expect(await redirected(["/ingest/gone"])).toEqual([line("/ingest/gone")]);
	}));

	it("tracks a bounded number of paths, since clients choose them", () => withClock(async (at) => {
		const lines = await redirected(Array.from({ length: 150 }, (_, i) => `/ingest/many/${i}`));
		expect(lines).toHaveLength(101);
		expect(lines.at(-1)).toBe(line("other paths"));
		at(60_000);
		expect(await redirected(["/ingest/many/149"])).toEqual(["[ingest] upstream redirects for other paths: 49 more not logged", line("/ingest/many/149")]);
	}));

	it("cuts a long path, and says by how much", async () => {
		const long = `/ingest/e/${"x".repeat(300)}`;
		const longest = `/ingest/e/${"y".repeat(190)}`;
		expect(await redirected([long, longest])).toEqual([line(`${long.slice(0, 200)}…(+110)`), line(longest)]);
	});

	it("starts afresh after a reset, as each test here does", async () => {
		expect(await redirected(["/ingest/reset", "/ingest/reset"])).toEqual([line("/ingest/reset")]);
		resetRedirectLog?.();
		expect(await redirected(["/ingest/reset"])).toEqual([line("/ingest/reset")]);
	});

	it.each([200, 204, 404, 503])("logs nothing for a %i", async (status) => {
		expect(await warnings(status, "/ingest/e/")).toEqual([]);
	});

	it("keeps a logged path on one line", async () => {
		const [[line]] = (await warnings(302, "/ingest/static/a%0A%0D%1B[2Jforged%20line")) as [[string]];
		expect(line).toStartWith("[ingest] upstream 302 for /ingest/static/a");
		expect(line.replace("[ingest] upstream 302 for ", "")).toMatch(/^[\x21-\x7e]+$/);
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
	const BODY = '{"status":1}';
	const GZIPPED = gzipSync(BODY);
	const closers: Array<() => unknown> = [];
	const seen: IncomingHttpHeaders[] = [];
	const urls: Array<string | undefined> = [];
	let entries: Array<[string, ProxyOptions]> = [];
	let origin = "";
	let targetHost = "";
	const listen = async (server: Server) => {
		await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
		closers.push(() => { server.closeAllConnections(); server.close(); });
		return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	};

	beforeAll(async () => {
		const target = await listen(createHttpServer((request, response) => {
			seen.push(request.headers);
			urls.push(request.url);
			for (const name of REFUSED_NAMES) response.setHeader(name, REFUSED.filter(([n]) => n === name).map(([, value]) => value));
			for (const [name, value] of Object.entries(KEPT)) response.setHeader(name, value);
			response.setHeader("content-encoding", "gzip");
			response.setHeader("content-length", GZIPPED.length);
			request.resume().on("end", () => response.end(GZIPPED));
		}));
		targetHost = new URL(target).host;
		// Not a literal specifier: the typecheck does not cover vite.config.ts.
		const specifier = "../../vite.config";
		const dev = ((await import(specifier)) as { default: { server: { proxy: Record<string, ProxyOptions> } } }).default.server.proxy;
		entries = Object.entries(dev).filter(([path]) => path.startsWith("/ingest"));
		const vite = await createViteServer({
			configFile: false,
			root: tmpdir(),
			logLevel: "silent",
			optimizeDeps: { noDiscovery: true, include: [] },
			server: { middlewareMode: true, hmr: false, watch: null, proxy: Object.fromEntries(entries.map(([path, entry]) => [path, { ...entry, target }])) },
		});
		closers.push(() => vite.close());
		origin = await listen(createHttpServer(vite.middlewares));
	});
	afterAll(async () => { for (const close of closers.splice(0).reverse()) await close(); });

	const send = (path: string) => fetch(`${origin}${path}/x`, {
		method: "POST",
		headers: { ...WITHHELD, ...SIGNED_IN, ...FORWARDED, "accept-encoding": "gzip, br", origin: APP, referer: INVITE },
		body: "hello",
	});

	it("has the three entries", () => {
		expect(entries.map(([path]) => path)).toEqual(["/ingest/static", "/ingest/array", "/ingest"]);
	});

	it("sends only allow-listed request headers, on each entry", async () => {
		for (const [path] of entries) {
			seen.length = 0;
			await (await send(path)).arrayBuffer();
			expect(seen).toHaveLength(1);
			const { host, connection, "content-length": length, ...headers } = seen[0]!;
			expect(host).toBe(targetHost);
			expect(length).toBe("5");
			expect(headers).toEqual({ ...FORWARDED, "accept-encoding": "gzip, br", origin: APP, referer: `${APP}/` });
		}
	});

	it("sends no client address header, in any letter case, on each entry", async () => {
		for (const [path] of entries) {
			for (const [, spell] of SPELLINGS) {
				seen.length = 0;
				const response = await fetch(`${origin}${path}/x`, { method: "POST", headers: { ...FORWARDED, ...spelled(spell), "accept-encoding": "gzip, br", origin: APP }, body: "hello" });
				await response.arrayBuffer();
				expect(seen).toHaveLength(1);
				const { host, connection, "content-length": length, ...headers } = seen[0]!;
				expect(Object.keys(headers).filter(name => name.toLowerCase() in CLIENT_ADDRESS)).toEqual([]);
				expect(JSON.stringify(headers)).not.toContain(ADDRESS);
				expect(headers).toEqual({ ...FORWARDED, "accept-encoding": "gzip, br", origin: APP });
			}
		}
	});

	it("relays only allow-listed response headers, on each entry", async () => {
		for (const [path] of entries) {
			const response = await send(path);
			await response.arrayBuffer();
			expect(REFUSED_NAMES.filter(name => response.headers.has(name))).toEqual([]);
			// `date`, `connection` and `keep-alive` are this server's own.
			const { date, connection, "keep-alive": keepAlive, ...relayed } = Object.fromEntries(response.headers);
			expect(relayed).toEqual({ ...KEPT, "content-encoding": "gzip", "content-length": String(GZIPPED.length) });
		}
	});

	it("relays the body, which still decodes, on each entry", async () => {
		for (const [path] of entries) {
			const response = await send(path);
			expect(response.status).toBe(200);
			expect(await response.text()).toBe(BODY);
		}
	});

	it("copies the rewritten path upstream, without cookies or the page URL", async () => {
		seen.length = 0;
		urls.length = 0;
		const response = await fetch(`${origin}/ingest/e/?ip=0`, { headers: { ...SIGNED_IN, referer: INVITE, "user-agent": "fixture-agent" } });
		await response.arrayBuffer();
		expect(urls).toEqual(["/e/?ip=0"]);
		expect(seen).toHaveLength(1);
		expect(seen[0]!.cookie).toBeUndefined();
		expect(seen[0]!.referer).toBe(`${APP}/`);
		expect(seen[0]!["user-agent"]).toBe("fixture-agent");
	});
});

describe("the other proxies", () => {
	const proxied = (rules: NonNullable<typeof config.routeRules>) => Object.entries(rules).filter(([, rule]) => rule?.proxy);

	it("are left as they are: the Nitro allow-list runs on /ingest alone", () => {
		const handled = (config.handlers ?? []).filter(handler => handler.handler === "server/routes/ingest.ts").map(handler => handler.route);
		expect(handled).toEqual(["/ingest", "/ingest/**"]);
		const rules = proxied(config.routeRules!);
		// A proxy rule on /ingest would carry no allow-list.
		expect(rules.filter(([path]) => path.startsWith("/ingest"))).toEqual([]);
		const others = [...proxied(teachingReportRouteRules("site")), ...proxied(teachingReportRouteRules("app")), ...rules];
		expect(others.length).toBeGreaterThan(0);
		for (const [, rule] of others) expect(JSON.stringify(rule)).not.toContain("filterHeaders");
	});

	it("are left as they are: three Vite entries take the allow-lists, one for each /ingest entry", async () => {
		const source = await Bun.file(new URL("../../vite.config.ts", import.meta.url)).text();
		expect(source.match(/\bbypass: filterAnalyticsRequest\b/g)).toHaveLength(3);
		expect(source.match(/\bconfigure: filterAnalyticsResponse\b/g)).toHaveLength(3);
		expect(source.match(/\bfilterAnalytics(?:Request|Response)\b/g)).toHaveLength(8);
	});
});

/**
 * The allow-list itself, called with raw names. Both live callers hand it names that are already lower case
 * (Node's IncomingMessage and the Fetch `Headers`), so neither proxy test can show the case rule; this does.
 */
describe("analyticsHeaderValue", () => {
	it("keeps an allowed header and drops a client address header, in any letter case", async () => {
		const { analyticsHeaderValue } = await import("../../server/utils/analytics-proxy");
		for (const [, spell] of SPELLINGS) {
			expect(analyticsHeaderValue(spell("user-agent"), "fixture-agent")).toBe("fixture-agent");
			expect(analyticsHeaderValue(spell("content-type"), "text/plain")).toBe("text/plain");
			expect(analyticsHeaderValue(spell("origin"), `${APP}/rooms/join/${TOKEN}`)).toBe(APP);
			expect(analyticsHeaderValue(spell("referer"), INVITE)).toBe(`${APP}/`);
			for (const name of Object.keys(CLIENT_ADDRESS)) expect(analyticsHeaderValue(spell(name), ADDRESS)).toBeUndefined();
			expect(analyticsHeaderValue(spell("cookie"), "keating_session=fixture")).toBeUndefined();
		}
		expect(analyticsHeaderValue("X-Real-IP", ADDRESS)).toBeUndefined();
		expect(analyticsHeaderValue("User-Agent", "fixture-agent")).toBe("fixture-agent");
	});
});
