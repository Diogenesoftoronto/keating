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
const originalFetch = globalThis.fetch;
globalThis.fetch = async function (input, init) {
	const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
	if (!loopback(url.hostname)) {
		record(url.hostname, url.port, "fetch");
		throw new TypeError(`offline-guard: fetch to ${url.hostname} refused in tests`);
	}
	return originalFetch(input, init);
};
