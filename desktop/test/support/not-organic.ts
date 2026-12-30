/**
 * Signing in to Not Organic, and asking it something, as the web app does on a
 * desktop. The browser and the provider are only here: nothing reaches the
 * network. `desktop/contract/rules/not-organic.json` holds what comes out, and
 * the Rust app is held to it.
 */
import { IDBFactory } from "../../../web/node_modules/fake-indexeddb/build/esm/index.js";
import { createNotOrganicDpopProof } from "../../../src/core/notorganic-auth.js";
import { SERVICE_ENDPOINTS } from "../../../packages/runtime-config/src/index.js";
import { firstChatSignInScopes, INVITE_LESSON_SCOPES, NotOrganicAuthorizationError } from "../../../web/src/notorganic-provider/authorization-contract.js";
import { readHostedFailure } from "../../../web/src/notorganic-provider/gateway-failure.js";
import { createNotOrganicInferenceFetch } from "../../../web/src/notorganic-provider/inference-fetch.js";
import { createNotOrganicModelListing, NOTORGANIC_CHAT_MODELS } from "../../../web/src/notorganic-provider/index.js";
import { NotOrganicPublicClient, publicClientConfig, publicClientMaxCostMicrousd } from "../../../web/src/notorganic-provider/public-client.js";
import { searchNotOrganicWeb } from "../../../web/src/notorganic-provider/web.js";
import { contractDirectory } from "./contract.js";

/** What the provider answers. Nothing: it cannot be reached. */
interface Reply {
  status?: number;
  headers?: Record<string, string>;
  body?: unknown;
}

const env = {
  VITE_NOTORGANIC_PUBLIC_ISSUER: SERVICE_ENDPOINTS.notorganic.api,
  VITE_NOTORGANIC_AUTHORIZATION_URL: SERVICE_ENDPOINTS.notorganic.authorization,
};
const config = publicClientConfig(env, undefined, true)!;
const SESSION = "keating.notorganic.session";
const LESSON = "/chat";

export const factsPath = `${contractDirectory}not-organic.json`;

/** What the Rust app has to know about the provider. */
export function writeFacts(): string {
  const { issuer, authorizationUrl, clientId, redirectUri, scope } = config;
  const facts = {
    about: "How Keating signs in to Not Organic, and the models there. Written by desktop/scripts/record-not-organic.ts.",
    issuer, authorizationUrl, accountPage: SERVICE_ENDPOINTS.notorganic.account, clientId, redirectUri, scope,
    lessonScopes: INVITE_LESSON_SCOPES, mostCostMicrousd: publicClientMaxCostMicrousd(env),
  };
  const models = NOTORGANIC_CHAT_MODELS.map((model) => `    ${JSON.stringify({ ...model, baseUrl: `${issuer}/v1` })}`);
  const lines = Object.entries(facts).map(([name, value]) => `  ${JSON.stringify(name)}: ${JSON.stringify(value)},\n`);
  return `{\n${lines.join("")}  "models": [\n${models.join(",\n")}\n  ]\n}\n`;
}

class Shelf {
  private readonly values = new Map<string, string>();
  getItem = (name: string) => this.values.get(name) ?? null;
  setItem = (name: string, value: string) => void this.values.set(name, value);
  removeItem = (name: string) => void this.values.delete(name);
}

const bytes = (text: string) => Uint8Array.from(Buffer.from(text, "base64url"));

/** Runs `task` in a browser that has this session, with a provider that gives this reply. */
async function visit<T>(session: object | null, reply: Reply | null | undefined, task: (visit: {
  client: NotOrganicPublicClient; fetch: typeof fetch; sent: Record<string, unknown>[]; saved: () => Record<string, unknown> | null;
}) => Promise<T>): Promise<T> {
  const browser = globalThis as Record<string, unknown>;
  const names = ["sessionStorage", "localStorage", "indexedDB"];
  const before = names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  for (const name of names) {
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value: name === "indexedDB" ? new IDBFactory() : new Shelf() });
  }
  const storage = browser.localStorage as Shelf;
  if (session) storage.setItem(SESSION, JSON.stringify(session));
  const sent: Record<string, unknown>[] = [];
  const answer = (async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push(await described(new Request(input, init)));
    if (!reply) throw new TypeError("Failed to fetch");
    const body = typeof reply.body === "string" ? reply.body : JSON.stringify(reply.body ?? null);
    return new Response(body, { status: reply.status ?? 200, headers: reply.headers });
  }) as typeof fetch;
  try {
    const saved = () => {
      const { accessToken, expiresAt, scope, refreshToken, refreshExpiresAt } = JSON.parse(storage.getItem(SESSION) ?? "null") ?? {};
      const seconds = (until?: number) => (until === undefined ? undefined : Math.round((until - Date.now()) / 1000));
      return accessToken ? { access: accessToken, seconds: seconds(expiresAt), scope, refresh: refreshToken, refreshSeconds: seconds(refreshExpiresAt) } : null;
    };
    return await task({ client: new NotOrganicPublicClient(config, answer), fetch: answer, sent, saved });
  } catch (error) {
    throw new Error(sentence(error));
  } finally {
    for (const [name, descriptor] of before) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete browser[name];
    }
  }
}

/** All that a learner reads about a failure. */
function sentence(error: unknown): string {
  const { message } = error as Error;
  if (!(error instanceof NotOrganicAuthorizationError)) return message;
  return [message, error.code === "email_not_verified" && "Follow the confirmation link from Not Organic, then return to Keating.",
    error.supportId && `Support reference ${error.supportId}.`].filter(Boolean).join(" ");
}

/** A request without what is different each time. */
async function described(request: Request) {
  const { pathname } = new URL(request.url);
  const header = (name: string) => request.headers.get(name) ?? undefined;
  const proof = header("dpop")?.split(".").slice(0, 2).map((part) => JSON.parse(Buffer.from(part, "base64url").toString()));
  const body = request.method === "GET" ? undefined : JSON.parse(await request.text());
  if (body?.dpop_jwk) body.dpop_jwk = body.dpop_jwk.crv;
  if (body?.device_name) body.device_name = "{name}";
  if (body?.code_verifier) body.code_verifier = "{verifier}";
  return {
    method: request.method, path: pathname,
    authorization: header("authorization"), key: header("idempotency-key")?.replace(/[0-9a-f-]{36}$/, "{id}"),
    mostCost: header("x-notorganic-max-cost-microusd"),
    proof: proof && { typ: proof[0].typ, alg: proof[0].alg, crv: proof[0].jwk.crv, htm: proof[1].htm, fits: proof[1].htu === request.url, ath: proof[1].ath },
    body,
  };
}

/** The address for the learner's browser, made with these unpredictable values. */
export async function signInAddress(verifier: string, state: string, invite?: string): Promise<string> {
  const values = [verifier, state].map(bytes);
  const { getRandomValues } = crypto;
  crypto.getRandomValues = ((into: Uint8Array) => (into.set(values.shift()!), into)) as typeof getRandomValues;
  try {
    return await visit(null, null, ({ client }) => {
      const { required, ...options } = firstChatSignInScopes(LESSON, false, []);
      return client.authorizationUrl(LESSON, required, { ...options, ...(invite ? { invite, signup: true } : {}) });
    });
  } finally {
    crypto.getRandomValues = getRandomValues;
  }
}

/** What is asked, and what is saved, when the browser comes back with these parameters. */
export const signedIn = (callback: Record<string, string>, reply?: Reply) => visit(null, reply, async ({ client, sent, saved }) => {
  const { required, ...options } = firstChatSignInScopes(LESSON, false, []);
  const state = new URL(await client.authorizationUrl(LESSON, required, options)).searchParams.get("state")!;
  await client.completeAuthorization(new URLSearchParams({ ...callback, state }));
  return { sent, saved: saved() };
});

/** What becomes of a session whose access has run out. */
export const renewed = (session: Record<string, unknown>, reply?: Reply) => visit(session, reply, async ({ client, sent, saved }) => {
  let error: string | undefined;
  await client.activeSession().catch((failure: unknown) => { error = sentence(failure); });
  return { sent, saved: saved(), error };
});

/** What a lesson asks, what is left of a refusal for the library that reads it, and what is left of the session. */
export const asked = (session: Record<string, unknown>, reply?: Reply) => visit(session, reply, async ({ client, fetch, sent, saved }) => {
  const url = `${config.issuer}/v1/responses`;
  const options = { fetch, idempotencyKey: `keating_${crypto.randomUUID()}`, maxCostMicrousd: publicClientMaxCostMicrousd(env) };
  const response = await createNotOrganicInferenceFetch(client, url, options)(url, { method: "POST", body: "{}" });
  const text = await response.text();
  let read: unknown = text;
  try { read = JSON.parse(text); } catch { /* It is no JSON. */ }
  return { sent, status: response.status, body: read, isSignedIn: saved() !== null };
});

/** What a search asks, what the tutor reads then, and whether the session is still there. Nobody signs in for it. */
export const searched = (session: Record<string, unknown> | null, query: string, reply?: Reply) => visit(session, reply, async ({ client, sent, saved }) => {
  const search = searchNotOrganicWeb(client, query, undefined, publicClientMaxCostMicrousd(env), async () => false);
  const answer = await search.then((text) => ({ text }), (failure: unknown) => ({ error: sentence(failure) }));
  return { sent, ...answer, isSignedIn: saved() !== null };
});

/** The models that are offered with this session and this answer of the provider. */
export const offered = (session: Record<string, unknown> | null, reply?: Reply) => visit(session, reply, async ({ client }) =>
  (await createNotOrganicModelListing({ storage: null }).list(client)).map(({ id }) => id));

/** What a saved failure says. */
export function said(error: string) {
  const { code, message, supportId } = readHostedFailure(error) ?? {};
  return code ? { code, message, supportId } : null;
}

/** What is signed when a device shows that it makes a request itself. The terminal app does it in the same words. */
export const signedWords = async (privateJwk: string, method: string, url: string, accessToken: string, now: number, jti: string) =>
  (await createNotOrganicDpopProof({ privateJwk, method, url, accessToken, now: () => now, jti })).split(".").slice(0, 2);
