import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { createServer as createHttpServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { H3 } from "h3";
import { routeRules } from "h3/rules";
import { proxy } from "h3/rules/proxy";
import { createServer as createViteServer } from "vite";
import config, { teachingReportRouteRules } from "../../nitro.config";
import { stripAnalyticsHeaders } from "../../scripts/analytics-proxy";

const ANALYTICS = ["/ingest", "/ingest/**", "/ingest/array", "/ingest/array/**", "/ingest/static", "/ingest/static/**"];
const INVITE = "https://chat.keating.help/rooms/join/fixture-invite-token";
const COOKIE = "app_session=fixture; ph_fixture_posthog=fixture-invite-token";

const proxied = (rules: NonNullable<typeof config.routeRules>) => Object.entries(rules).filter(([, rule]) => rule?.proxy);

describe("analytics proxy rules", () => {
	it("filter Cookie and Referer on every /ingest path and on no other proxy", () => {
		const rules = proxied(config.routeRules!);
		const analytics = rules.filter(([path]) => path.startsWith("/ingest"));
		expect(analytics.map(([path]) => path).sort()).toEqual(ANALYTICS);
		for (const [, rule] of analytics) expect((rule!.proxy as { filterHeaders?: string[] }).filterHeaders).toEqual(["cookie", "referer"]);

		const others = [...proxied(teachingReportRouteRules("site")), ...proxied(teachingReportRouteRules("app")), ...rules.filter(([path]) => !path.startsWith("/ingest"))];
		expect(others.length).toBeGreaterThan(0);
		for (const [, rule] of others) expect(JSON.stringify(rule)).not.toContain("filterHeaders");
	});

	it.each([
		["/ingest", "https://us.i.posthog.com"],
		["/ingest/e/?ip=0", "https://us.i.posthog.com/e/?ip=0"],
		["/ingest/array", "https://us-assets.i.posthog.com/array"],
		["/ingest/array/phc_fixture/config.js", "https://us-assets.i.posthog.com/array/phc_fixture/config.js"],
		["/ingest/static", "https://us-assets.i.posthog.com/static"],
		["/ingest/static/web-vitals.js", "https://us-assets.i.posthog.com/static/web-vitals.js"],
	])("forwards %s without cookies or the page URL", async (path, target) => {
		const upstream = spyOn(globalThis, "fetch").mockImplementation((async () => new Response("ok")) as unknown as typeof fetch);
		try {
			const rules = Object.fromEntries(proxied(config.routeRules!));
			const app = new H3().use(routeRules(rules, { handlers: { proxy } }));
			await app.request(`https://chat.keating.help${path}`, { headers: { Cookie: COOKIE, Referer: INVITE, "User-Agent": "fixture-agent" } });
			expect(upstream).toHaveBeenCalledTimes(1);
			const [url, init] = upstream.mock.calls[0]!;
			expect(String(url)).toBe(target);
			const headers = new Headers(init?.headers);
			expect(headers.has("referer")).toBe(false);
			expect(headers.has("cookie")).toBe(false);
			expect(headers.get("user-agent")).toBe("fixture-agent");
		} finally {
			upstream.mockRestore();
		}
	});
});

describe("analytics dev proxy", () => {
	const closers: Array<() => unknown> = [];
	afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); });
	const listen = async (server: Server) => {
		await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
		closers.push(() => { server.closeAllConnections(); server.close(); });
		return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	};

	it("is applied to every Vite /ingest entry and no other", async () => {
		const source = await Bun.file(new URL("../../vite.config.ts", import.meta.url)).text();
		const entries = [...source.matchAll(/^ {6}"(\/[^"]+)": \{\n((?: {8}.*\n)+?) {6}\},/gm)];
		const filtered = entries.filter(([, , body]) => body!.includes("bypass: stripAnalyticsHeaders")).map(([, path]) => path!);
		expect(filtered.sort()).toEqual(["/ingest", "/ingest/array", "/ingest/static"]);
		expect(source.match(/stripAnalyticsHeaders/g)).toHaveLength(4);
	});

	it("drops Cookie and Referer before Vite copies the request upstream", async () => {
		const seen: Array<{ url?: string; headers: IncomingHttpHeaders }> = [];
		const target = await listen(createHttpServer((request, response) => {
			seen.push({ url: request.url, headers: request.headers });
			response.end("ok");
		}));
		const vite = await createViteServer({
			configFile: false,
			root: tmpdir(),
			logLevel: "silent",
			optimizeDeps: { noDiscovery: true, include: [] },
			server: {
				middlewareMode: true,
				hmr: false,
				watch: null,
				proxy: { "/ingest": { target, rewrite: path => path.replace(/^\/ingest/, ""), bypass: stripAnalyticsHeaders } },
			},
		});
		closers.push(() => vite.close());
		const origin = await listen(createHttpServer(vite.middlewares));

		const response = await fetch(`${origin}/ingest/e/?ip=0`, { headers: { Cookie: COOKIE, Referer: INVITE, "User-Agent": "fixture-agent" } });
		expect(await response.text()).toBe("ok");
		expect(seen).toHaveLength(1);
		expect(seen[0]!.url).toBe("/e/?ip=0");
		expect(seen[0]!.headers.referer).toBeUndefined();
		expect(seen[0]!.headers.cookie).toBeUndefined();
		expect(seen[0]!.headers["user-agent"]).toBe("fixture-agent");
	});
});
