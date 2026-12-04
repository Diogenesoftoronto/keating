// Preloaded into the built server by analytics-proxy-wire.test.ts (node --import). PostHog fetches go to
// the test's loopback recorder, and no other fetch may leave loopback.
const original = globalThis.fetch;
globalThis.fetch = (input, init) => {
	const url = new URL(typeof input === "string" ? input : input.url ?? input.href);
	if (url.hostname.endsWith(".posthog.com")) return original(`${process.env.WIRE_RECORDER}/${url.hostname}${url.pathname}${url.search}`, init);
	if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") return Promise.reject(new TypeError(`ingest wire test: refused ${url.hostname}`));
	return original(input, init);
};
