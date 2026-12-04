/**
 * What the same-origin `/ingest` proxy may hand to PostHog, and what it may hand back. The browser
 * sends this origin's cookies, the learner's sign-in cookie among them, and often the whole page URL,
 * which on an invitation or share page is a capability. The browser also believes whatever headers
 * come back as this origin's own. Both directions are allow-lists: a header not named does not pass.
 */
import type { IncomingMessage } from "node:http";

/**
 * Describe the request and its body. `accept-encoding` leaves through the dev proxy only: h3 never
 * forwards the browser's, so in production the server's fetch states its own.
 */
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

/**
 * Response headers the analytics hosts may set: how to read this one response and how long to cache
 * it. Nothing here changes how the browser treats the rest of the origin, which rules out cookies,
 * site data, security and reporting policies, CORS, redirects and preloads.
 */
export const ANALYTICS_RESPONSE_HEADERS: ReadonlySet<string> = new Set([
  // The body. Nitro receives it decoded and states no encoding or length; the dev proxy passes both.
  "content-type", "content-encoding", "content-length",
  // Only makes the browser stricter about that content type.
  "x-content-type-options",
  // Caching of this response.
  "age", "cache-control", "etag", "expires", "last-modified", "vary",
  // posthog-js waits this long before it retries.
  "retry-after",
]);

/** Vite dev proxy `configure`: applies the response allow-list before the headers are copied back. */
export function filterAnalyticsResponse(proxy: { on(event: "proxyRes", listener: (response: IncomingMessage) => void): unknown }): void {
  proxy.on("proxyRes", (response) => {
    for (const name of Object.keys(response.headers)) {
      if (!ANALYTICS_RESPONSE_HEADERS.has(name)) delete response.headers[name];
    }
  });
}

const REDIRECT_LOG_MS = 60_000;
const REDIRECT_LOG_PATHS = 100;
const redirectLog = new Map<string, { until: number; suppressed: number }>();

/**
 * A redirect loses its Location on the way back, so this line is how one gets noticed. It names the
 * status and the request path, with nothing from the query or any header. The path is logged as
 * received: an encoded `%3F` stays literal, so whatever follows it is part of the path and is logged.
 *
 * One line per path per minute, with the number held back since the one before. Clients choose paths,
 * so only so many are tracked apart and the rest share one line. A path dropped to make room loses
 * its count.
 */
export function logAnalyticsRedirect(status: number, path: string): void {
  const now = Date.now();
  let key = path;
  if (!redirectLog.has(key) && redirectLog.size >= REDIRECT_LOG_PATHS) {
    for (const [tracked, entry] of redirectLog) if (entry.until <= now) redirectLog.delete(tracked);
    if (redirectLog.size >= REDIRECT_LOG_PATHS) key = "other paths";
  }
  const last = redirectLog.get(key);
  if (last && now < last.until) {
    last.suppressed += 1;
    return;
  }
  redirectLog.set(key, { until: now + REDIRECT_LOG_MS, suppressed: 0 });
  const held = last?.suppressed ? ` (${last.suppressed} more not logged)` : "";
  console.warn(`[ingest] upstream ${status} for ${key}${held}`);
}
