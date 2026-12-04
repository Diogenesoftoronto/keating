/**
 * `/ingest` on the wire, through the built server: what reaches the analytics host and what comes back.
 * Opt in with a production build:
 *   KEATING_INGEST_WIRE_OUTPUT=$PWD/.output bun test src/test/analytics-proxy-wire.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, request as httpRequest, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { KEPT, REFUSED, REFUSED_NAMES } from "./fixtures/ingest-response";

const OUTPUT = process.env.KEATING_INGEST_WIRE_OUTPUT;
const TOKEN = "fixture-invite-token";
const BODY = '{"status":1}';
const PATHS = [
	["/ingest", "/us.i.posthog.com/"],
	["/ingest/e/?ip=0", "/us.i.posthog.com/e/?ip=0"],
	["/ingest/array", "/us-assets.i.posthog.com/array"],
	["/ingest/array/phc_fixture/config.js", "/us-assets.i.posthog.com/array/phc_fixture/config.js"],
	["/ingest/static", "/us-assets.i.posthog.com/static"],
	["/ingest/static/web-vitals.js", "/us-assets.i.posthog.com/static/web-vitals.js"],
] as const;

/** The app's `/**` route rule. Its values replace whatever the analytics host sends under these names. */
const APP_OWN = {
	"cache-control": "no-store, no-transform",
	vary: "Accept-Encoding",
	"cross-origin-opener-policy": "same-origin",
	"cross-origin-embedder-policy": "credentialless",
};
/** Framing the server states itself. */
const FRAMING = ["date", "connection", "keep-alive", "transfer-encoding"];

const listen = async (server: Server) => {
	await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
	return (server.address() as AddressInfo).port;
};

describe.skipIf(!OUTPUT)("the built server's /ingest proxy on the wire", () => {
	const seen: Array<{ method?: string; url?: string; headers: IncomingHttpHeaders; body: string }> = [];
	const recorder = createServer((request, response) => {
		const chunks: Buffer[] = [];
		request.on("data", chunk => chunks.push(chunk)).on("end", () => {
			seen.push({ method: request.method, url: request.url, headers: request.headers, body: Buffer.concat(chunks).toString() });
			const redirect = Number(new URL(request.url!, "http://recorder").searchParams.get("redirect"));
			const body = gzipSync(BODY);
			for (const name of REFUSED_NAMES) response.setHeader(name, REFUSED.filter(([n]) => n === name).map(([, value]) => value));
			for (const [name, value] of Object.entries(KEPT)) response.setHeader(name, value);
			response.setHeader("content-encoding", "gzip");
			response.setHeader("content-length", body.length);
			if (redirect) response.statusCode = redirect;
			response.end(body);
		});
	});
	let server: ChildProcess;
	let errors = "";
	let state = "";
	let port = 0;
	let app = "";

	const send = (method: string, path: string, headers: Record<string, string>, body?: string) =>
		new Promise<{ status: number; headers: IncomingHttpHeaders; body: string }>((done, fail) => {
			const request = httpRequest({ host: "127.0.0.1", port, method, path, headers }, response => {
				const chunks: Buffer[] = [];
				response.on("data", chunk => chunks.push(chunk)).on("end", () => done({ status: response.statusCode!, headers: response.headers, body: Buffer.concat(chunks).toString() }));
			});
			request.on("error", fail);
			request.end(body);
		});

	beforeAll(async () => {
		const entry = join(resolve(OUTPUT!), "server/index.mjs");
		if (!existsSync(entry)) throw new Error(`No built server at ${entry}`);
		const recorderPort = await listen(recorder);
		const probe = createServer();
		port = await listen(probe);
		await new Promise(done => probe.close(done));
		app = `http://127.0.0.1:${port}`;
		state = mkdtempSync(join(tmpdir(), "keating-ingest-wire-"));
		server = spawn("node", ["--import", join(import.meta.dirname, "fixtures/ingest-wire-stub.mjs"), entry], {
			cwd: state,
			stdio: ["ignore", "ignore", "pipe"],
			env: {
				PATH: process.env.PATH, PORT: String(port), HOST: "127.0.0.1", NITRO_PORT: String(port), NITRO_HOST: "127.0.0.1", NODE_ENV: "production",
				KEATING_SERVER_STATE_DIR: state, KEATING_COURSES_STORAGE_DIR: join(state, "courses"), WIRE_RECORDER: `http://127.0.0.1:${recorderPort}`,
			},
		});
		server.stderr!.on("data", chunk => { errors += chunk; });
		for (let attempt = 0; ; attempt++) {
			try { await send("GET", "/", {}); break; }
			catch (error) {
				if (attempt > 200) throw error;
				await new Promise(done => setTimeout(done, 100));
			}
		}
	}, 60_000);

	afterAll(() => {
		server?.kill("SIGKILL");
		recorder.closeAllConnections();
		recorder.close();
		if (state) rmSync(state, { recursive: true, force: true });
	});

	const sessions = {
		"signed out": { cookie: `ph_fixture_posthog=${TOKEN}; theme=dark` },
		"signed in": { cookie: `keating_course_session=${"a".repeat(64)}`, authorization: "DPoP fixture-access-token", dpop: "fixture-proof", "x-api-key": "fixture-key" },
	};

	for (const [account, session] of Object.entries(sessions)) {
		it(`${account}: only allow-listed request headers reach the analytics host, with the body`, async () => {
			for (const [path, target] of PATHS) {
				for (const method of ["GET", "POST"]) {
					seen.length = 0;
					const body = method === "POST" ? "hello" : undefined;
					await send(method, path, {
						accept: "*/*", "accept-encoding": "br", "accept-language": "en-CA", "user-agent": "wire-agent", "sec-ch-ua": '"Chromium"',
						"x-forwarded-proto": "https", "x-forwarded-host": "chat.keating.help",
						origin: app, referer: `${app}/rooms/join/${TOKEN}?from=email`, ...session,
						...(body ? { "content-type": "text/plain", "content-length": String(body.length) } : {}),
					}, body);
					expect(seen).toHaveLength(1);
					const sent = seen[0]!;
					expect([sent.method, sent.url, sent.body]).toEqual([method, target, body ?? ""]);
					// Node's fetch adds `host`, `connection`, `accept-language: *`, `sec-fetch-mode` and its own encodings.
					const { host, connection, ...headers } = sent.headers;
					expect(headers).toEqual({
						accept: "*/*", "user-agent": "wire-agent", origin: app, referer: `${app}/`,
						"accept-language": "*", "sec-fetch-mode": "cors", "accept-encoding": "gzip, deflate",
						...(body ? { "content-type": "text/plain", "content-length": "5" } : {}),
					});
					expect(JSON.stringify([sent.url, sent.headers])).not.toContain(TOKEN);
				}
			}
		});
	}

	const expected = () => {
		const { "cache-control": _, vary: __, ...passed } = KEPT;
		return { ...passed, ...APP_OWN };
	};

	it("only allow-listed response headers reach the browser, on any status", async () => {
		for (const [path] of PATHS) {
			for (const [method, status] of [["GET", 200], ["POST", 200], ["GET", 302], ["POST", 307]] as const) {
				const response = await send(method, status === 200 ? path : `${path}${path.includes("?") ? "&" : "?"}redirect=${status}`, { origin: app });
				expect(response.status).toBe(status);
				expect(Object.fromEntries(Object.entries(response.headers).filter(([name]) => !FRAMING.includes(name)))).toEqual(expected());
			}
		}
	});

	it("logs an upstream redirect by status and path, with no query or headers", async () => {
		const logged = () => errors.split("\n").filter(line => line.includes("[ingest]"));
		await new Promise(done => setTimeout(done, 200));
		errors = "";
		// A path no earlier test redirected: the line is limited to one per path per minute.
		await send("GET", "/ingest/wire-log/", { origin: app });
		for (let i = 0; i < 2; i++) await send("GET", `/ingest/wire-log/?redirect=302&token=${TOKEN}`, { origin: app, cookie: `a=${TOKEN}`, referer: `${app}/rooms/join/${TOKEN}` });
		for (let attempt = 0; !logged().length && attempt < 20; attempt++) await new Promise(done => setTimeout(done, 100));
		// Long enough for a second line to have arrived, had there been one.
		await new Promise(done => setTimeout(done, 200));
		expect(logged()).toEqual(["[ingest] upstream 302 for /ingest/wire-log/"]);
		expect(errors).not.toContain(TOKEN);
	});

	it("the gzip body of the analytics host arrives decoded", async () => {
		for (const [path] of PATHS) {
			for (const method of ["GET", "POST"]) {
				const response = await send(method, path, { "accept-encoding": "gzip" });
				expect(response.headers["content-encoding"]).toBeUndefined();
				expect(response.body).toBe(BODY);
			}
		}
	});
});
