/**
 * The providers and models that the web app offers before it has asked anybody
 * for news: `desktop/contract/models.json`. The Rust app reads that file.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MODEL_FAMILIES } from "../../../packages/runtime-config/src/index.js";
import { contractDirectory } from "./contract.js";
import { hostedSearch } from "./search.js";

export const modelsPath = `${contractDirectory}models.json`;

interface Model { id: string; name: string; provider: string }

export interface ProviderEntry {
  id: string;
  name: string;
  /** Explains how to get a key. */
  keyPage: string;
  /** The model that a learner gets who has just connected this provider. */
  default: string;
  /** Who searches the web for a learner with a key for this provider, and the tool that the provider runs for it. */
  search?: Awaited<ReturnType<typeof hostedSearch>>;
  /** Whose newest model a new learner gets, the best family first. */
  families?: readonly string[];
  /** Models that Keating describes itself. What models.dev says about them does not count. */
  own?: string[];
  models: Model[];
}

const load = (path: string) => import(pathToFileURL(fileURLToPath(new URL(`../../../web/${path}`, import.meta.url))).href);

/** In the order of the web app's model picker. */
export async function offeredProviders(): Promise<ProviderEntry[]> {
  const [catalog, picker, choice, links, pi, bundled] = await Promise.all([
    load("src/lib/models-dev-catalog.ts"),
    load("src/lib/model-catalog.ts"),
    load("src/lib/provider-models.ts"),
    load("src/lib/tutorial-links.ts"),
    load("node_modules/@earendil-works/pi-ai/dist/providers/all.js"),
    load("node_modules/@earendil-works/pi-ai/dist/compat.js"),
  ]);
  const names = pi.builtinModels();
  const ids = [...catalog.getCloudProviderIds()].sort(picker.compareModelProviders);
  return Promise.all(ids.map(async (id: string) => {
    const models: Model[] = catalog.getCloudProviderModels(id);
    const preferred = choice.fallbackChatModelIds(id).find((wanted: string) => models.some((model) => model.id === wanted));
    const label = picker.displayModelProvider(id);
    const own = models.filter((model) => !bundled.getModels(id)?.includes(model)).map((model) => model.id);
    return {
      id,
      // The web app shows the plain id where it has no label.
      name: label === id ? names.getProvider(id)?.name ?? id : label,
      keyPage: links.tutorialApiKeyHref(id),
      default: preferred ?? models[0]!.id,
      search: await hostedSearch(id),
      families: (MODEL_FAMILIES.webChat as Record<string, readonly string[]>)[id],
      own: own.length ? own : undefined,
      models: [...models].sort((one, other) => one.name.localeCompare(other.name) || one.id.localeCompare(other.id)),
    };
  }));
}

/** One line for each model, so that a change can be read. */
export function writeProviders(providers: ProviderEntry[]): string {
  const entry = ({ models, ...head }: ProviderEntry) =>
    `    ${JSON.stringify(head).slice(0, -1)}, "models": [\n${models.map((model) => `      ${JSON.stringify(model)}`).join(",\n")}\n    ]}`;
  const about = "The providers and models that the web app offers, in the order of its picker. Written by desktop/scripts/record-models.ts.";
  return `{\n  "about": ${JSON.stringify(about)},\n  "providers": [\n${providers.map(entry).join(",\n")}\n  ]\n}\n`;
}

export const offlineModelsPath = `${contractDirectory}offline-models.json`;

/** The list of the models that run on this computer, with what the web app knows of each. The rest stays. */
export async function writeOfflineModels(): Promise<string> {
  const { DESKTOP_OFFLINE_MODELS } = await load("src/lib/desktop-offline.ts");
  const list = JSON.parse(readFileSync(offlineModelsPath, "utf8"));
  return `${JSON.stringify({ ...list, models: DESKTOP_OFFLINE_MODELS }, null, 2)}\n`;
}

export const serversPath = `${contractDirectory}servers.json`;

interface ServerCase {
  name: string;
  provider: Record<string, unknown>;
  /** What the server answers, by method, path and, where one is asked for, model. Anything else is not found. */
  replies: Record<string, unknown>;
  /** Recorded: the models that the web app finds. */
  models?: unknown[];
}

/** Lets the web app look for models on a server that answers from the case. */
export async function modelsOnServer(item: ServerCase): Promise<unknown[]> {
  const { discoverCustomProviderModels } = await load("src/lib/provider-models.ts");
  const { fetch } = globalThis;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    // The web app asks through its own server, which exists only for browsers.
    const path = String(url).replace("/api/chat-proxy", "");
    const model = init?.body ? ` ${JSON.parse(String(init.body)).model}` : "";
    const reply = item.replies[`${init?.method} ${path}${model}`];
    return reply === undefined ? new Response("", { status: 404 }) : Response.json(reply);
  }) as unknown as typeof fetch;
  try {
    return JSON.parse(JSON.stringify(await discoverCustomProviderModels(item.provider)));
  } finally {
    globalThis.fetch = fetch;
  }
}
