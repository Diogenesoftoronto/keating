import { defineEventHandler, type HTTPResponse } from "h3";
import { proxy } from "h3/rules/proxy";
import { ANALYTICS_RESPONSE_HEADERS, analyticsProxyHeaders } from "../utils/analytics-proxy";

/**
 * PostHog reverse proxy. The browser SDK is configured with `api_host: '/ingest'` so analytics
 * traffic is same-origin (avoids ad blockers / third-party cookie issues). In dev this is handled
 * by web/vite.config.ts `server.proxy`.
 */
const UPSTREAMS = [
  ["/ingest/static", "https://us-assets.i.posthog.com/static"],
  ["/ingest/array", "https://us-assets.i.posthog.com/array"],
  ["/ingest", "https://us.i.posthog.com"],
] as const;

export default defineEventHandler(async (event) => {
  const path = event.url.pathname;
  const [base, to] = UPSTREAMS.find(([prefix]) => path === prefix || path.startsWith(`${prefix}/`)) ?? UPSTREAMS[2];
  // h3's route-rule proxy resolves the target and rejects tails that escape it.
  const options = { ...(path === base ? { to } : { to: `${to}/**`, base }), ...analyticsProxyHeaders(event.req.headers) };
  const response = await (proxy.handler({ options } as Parameters<typeof proxy.handler>[0])(event, async () => {}) as Promise<HTTPResponse>);
  // A redirect loses its Location below, so this line is how one gets noticed. No query and no headers.
  if (response.status >= 300 && response.status < 400) console.warn(`[ingest] upstream ${response.status} for ${path}`);
  for (const name of [...response.headers.keys()]) {
    if (!ANALYTICS_RESPONSE_HEADERS.has(name)) response.headers.delete(name);
  }
  return response;
});
