/**
 * Searching the web with a learner's own key, as the web app does it. Nothing
 * here reaches the network: what the provider answers stands in the case.
 */
import { fileURLToPath, pathToFileURL } from "node:url";

const load = (path: string) => import(pathToFileURL(fileURLToPath(new URL(`../../../web/src/${path}`, import.meta.url))).href);

/** The model that searches for a learner who has a key for this provider, and the tool that the provider runs for it. */
export async function hostedSearch(provider: string): Promise<{ model: unknown; tool: unknown } | undefined> {
  const { applyProviderWebSearch, resolveAuxiliaryWebSearchModel } = await load("hooks/keating-stream.ts");
  const found = await resolveAuxiliaryWebSearchModel({ getApiKey: async (id: string) => (id === provider ? "key" : undefined) });
  if (!found) return undefined;
  const { tools, config } = applyProviderWebSearch({}, found.model, true);
  return { model: found.model, tool: (tools ?? config.tools)[0] };
}

/** What is asked for a search, and what the tutor reads when the provider answers this. */
export async function searched(provider: string, query: string, reply: string) {
  const { resolveAuxiliaryWebSearchModel, searchWithAuxiliaryModel } = await load("hooks/keating-stream.ts");
  const found = await resolveAuxiliaryWebSearchModel({ getApiKey: async (id: string) => (id === provider ? "key" : undefined) });
  const { fetch } = globalThis;
  const place = Object.getOwnPropertyDescriptor(globalThis, "location");
  let sent: unknown;
  // In a browser some requests go through Keating's own server, which gets the real address in a header.
  Object.defineProperty(globalThis, "location", { configurable: true, value: { origin: "http://keating.test" } });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const target = request.headers.get("x-target-url");
    const { pathname } = new URL(request.url);
    const path = target ? `${new URL(target).pathname.replace(/\/$/, "")}${pathname.replace("/api/chat-proxy", "")}` : pathname;
    sent = { path, body: await request.json() };
    return new Response(reply, { headers: { "content-type": "text/event-stream" } });
  }) as typeof fetch;
  try {
    const answer = await searchWithAuxiliaryModel(query, found).then((text: string) => ({ text }), (error: Error) => ({ error: error.message }));
    return { sent, ...answer };
  } finally {
    globalThis.fetch = fetch;
    if (place) Object.defineProperty(globalThis, "location", place);
    else delete (globalThis as { location?: unknown }).location;
  }
}
