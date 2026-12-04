// Test-only preload (node --import) for the SV1 disconnect test. The server's provider hosts are
// compiled-in https URLs; this sends them to the loopback stub so the real proxy, streaming and
// cancellation code runs. Any other non-loopback fetch is refused. No application code changes.
import net from "node:net";
import tls from "node:tls";

const STUB_PORT = Number(process.env.SV1_STUB_PORT ?? 45993);
const ROUTES = {
  "api.openai.com": "/openai",
  "us.i.posthog.com": "/posthog",
  "us-assets.i.posthog.com": "/posthog",
  "api.typesafe.ai": "/typesafe",
  "sv1-issuer.invalid": "/notorganic",
};
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);
const realFetch = globalThis.fetch;

globalThis.fetch = function sv1Fetch(input, init) {
  const raw = typeof input === "string" || input instanceof URL ? String(input) : input?.url;
  let url;
  try { url = new URL(raw); } catch { return realFetch(input, init); }
  if (LOOPBACK.has(url.hostname)) return realFetch(input, init);
  const prefix = ROUTES[url.hostname];
  if (prefix === undefined) {
    console.error(`sv1-shim refused a non-loopback fetch to ${url.hostname}`);
    return Promise.reject(new TypeError("sv1-shim: outside network is blocked"));
  }
  const target = `http://127.0.0.1:${STUB_PORT}${prefix}${url.pathname}${url.search}`;
  return realFetch(typeof input === "string" || input instanceof URL ? target : new Request(target, input), init);
};

// The Live relay dials wss:// through ws, which calls tls.connect.
const realConnect = tls.connect;
tls.connect = function sv1Connect(...args) {
  const options = typeof args[0] === "object" ? args[0] : {};
  if (options.host === "sv1-issuer.invalid") return net.connect({ host: "127.0.0.1", port: STUB_PORT });
  return realConnect.apply(this, args);
};
