/**
 * What the same-origin `/ingest` proxy may hand to PostHog. The browser sends this origin's cookies,
 * the learner's sign-in cookie among them, and often the whole page URL, which on an invitation or
 * share page is a capability. PostHog needs none of that, so this is an allow-list: a header that is
 * not named here does not leave, and the analytics hosts cannot set cookies on this origin.
 */
import type { IncomingMessage } from "node:http";

/** Describe the request and its body. Server fetches state their own `accept-encoding`. */
const REQUEST_HEADERS = ["accept", "accept-encoding", "content-encoding", "content-length", "content-type", "user-agent"];
/** Cut to scheme, host and port. posthog-js sends the referring origin for PostHog's domain checks. */
const ORIGIN_HEADERS = ["origin", "referer"];
/** Client address headers, passed on as before. Whether PostHog should get them is a separate question. */
const CLIENT_ADDRESS_HEADERS = ["cf-connecting-ip", "forwarded", "true-client-ip", "x-client-ip", "x-forwarded-for", "x-real-ip"];

export const ANALYTICS_HEADERS: ReadonlySet<string> = new Set([...REQUEST_HEADERS, ...ORIGIN_HEADERS, ...CLIENT_ADDRESS_HEADERS]);

/** The value to forward for a request header, or `undefined` to drop the header. */
export function analyticsHeaderValue(name: string, value: string): string | undefined {
  if (!ANALYTICS_HEADERS.has(name)) return undefined;
  if (!ORIGIN_HEADERS.includes(name)) return value;
  try {
    const { origin } = new URL(value);
    if (origin === "null") return undefined;
    return name === "referer" ? `${origin}/` : origin;
  } catch {
    return undefined;
  }
}

/** h3 proxy options that apply the allow-list to one request. h3 itself offers only a deny-list. */
export function analyticsProxyHeaders(incoming: Headers) {
  const filterHeaders: string[] = [];
  const headers: Record<string, string> = {};
  for (const [name, value] of incoming) {
    const forwarded = analyticsHeaderValue(name, value);
    if (forwarded === undefined) filterHeaders.push(name);
    else if (forwarded !== value) headers[name] = forwarded;
  }
  return { filterHeaders, headers };
}

/** Node's proxy needs these to frame the request; `changeOrigin` replaces `host`. */
const NODE_FRAMING_HEADERS = ["connection", "host", "transfer-encoding"];

/** Vite dev proxy `bypass`: runs before the request is copied upstream, and returning nothing proxies it. */
export function filterAnalyticsRequest(request: IncomingMessage): undefined {
  for (const [name, value] of Object.entries(request.headers)) {
    if (NODE_FRAMING_HEADERS.includes(name)) continue;
    const forwarded = analyticsHeaderValue(name, String(value));
    if (forwarded === undefined) delete request.headers[name];
    else request.headers[name] = forwarded;
  }
}

/** Vite dev proxy `configure`: strips cookies from the analytics host's response. */
export function stripAnalyticsCookies(proxy: { on(event: "proxyRes", listener: (response: IncomingMessage) => void): unknown }): void {
  proxy.on("proxyRes", (response) => {
    delete response.headers["set-cookie"];
  });
}
