/**
 * The same-origin `/ingest` proxy hands browser requests to PostHog, which identifies them from
 * their bodies. The headers would add what PostHog must not have: every cookie of this origin, and
 * the whole page URL as Referer. An invitation's URL is a capability, so neither proxy forwards them.
 */
import type { IncomingMessage } from "node:http";

export const ANALYTICS_FILTERED_HEADERS = ["cookie", "referer"];

/** Nitro route rule for one analytics path. */
export const analyticsRouteRule = (to: string) => ({ proxy: { to, filterHeaders: ANALYTICS_FILTERED_HEADERS } });

/** Vite dev proxy `bypass`: runs before the request is copied upstream, and returning nothing proxies it. */
export function stripAnalyticsHeaders(request: IncomingMessage): undefined {
  for (const name of ANALYTICS_FILTERED_HEADERS) delete request.headers[name];
}
