// Preloaded into the Nitro server under test (node --import). Refuses every outbound connection that is
// not to loopback, so a missed route can never reach notorganic.info, a model provider or any live host.
// Each refusal is appended to KEATING_E2E_SERVER_BLOCKS (one JSON line), which the suite checks.
import net from "node:net";
import fs from "node:fs";

const LOG = process.env.KEATING_E2E_SERVER_BLOCKS;
const loopback = host => !host || host === "localhost" || host === "::1" || /^127\./.test(host) || host === "0.0.0.0";
function record(host, port, via) {
	const line = JSON.stringify({ at: new Date().toISOString(), host, port, via }) + "\n";
	if (LOG) try { fs.appendFileSync(LOG, line); } catch {}
	process.stderr.write(`[offline-guard] blocked ${via} ${host}:${port}\n`);
}
const original = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
	// net.connect()/net.createConnection() pass Node's normalized [options, callback] array as args[0].
	const first = Array.isArray(args[0]) ? args[0][0] : args[0];
	const options = typeof first === "object" && first !== null ? first : { port: first, host: typeof args[1] === "string" ? args[1] : undefined };
	if (!options.path && !loopback(options.host)) {
		record(options.host, options.port, "socket");
		const error = Object.assign(new Error(`offline-guard: outbound connection to ${options.host} refused in tests`), { code: "ECONNREFUSED" });
		process.nextTick(() => this.destroy(error));
		return this;
	}
	return original.apply(this, args);
};
// KEATING_E2E_SERVER_CAPTURE (optional file): for each refused fetch, also record the method, URL and the
// request headers the server would have sent. This is how a test sees what a proxy (e.g. /ingest -> PostHog)
// forwards. Credentials are redacted; everything else is kept so a test can search it for a capability.
const CAPTURE = process.env.KEATING_E2E_SERVER_CAPTURE;
const REDACT = new Set(["authorization", "dpop", "x-api-key", "proxy-authorization"]);
function capture(input, init, url) {
	if (!CAPTURE) return;
	try {
		const headers = new Headers(init?.headers ?? (typeof input === "object" && !(input instanceof URL) ? input.headers : undefined));
		const out = {};
		for (const [name, value] of headers) out[name] = REDACT.has(name) ? "[redacted]" : value;
		const method = init?.method ?? (typeof input === "object" && !(input instanceof URL) ? input.method : undefined) ?? "GET";
		fs.appendFileSync(CAPTURE, JSON.stringify({ at: new Date().toISOString(), method, url: url.href, headers: out }) + "\n");
	} catch {}
}
const originalFetch = globalThis.fetch;
globalThis.fetch = async function (input, init) {
	const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
	if (!loopback(url.hostname)) {
		capture(input, init, url);
		record(url.hostname, url.port, "fetch");
		throw new TypeError(`offline-guard: fetch to ${url.hostname} refused in tests`);
	}
	return originalFetch(input, init);
};
