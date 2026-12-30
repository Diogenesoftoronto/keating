/**
 * Conversations with model providers, as Pi (the library behind the web app)
 * leads them. Each file in `desktop/contract/exchanges` holds questions and the
 * raw responses of a provider; `desktop/scripts/record-exchanges.ts` adds what
 * Pi sends and what it makes of a response. The Rust app is held to the same.
 *
 * Nothing here reaches the network: Pi gets its answers from the file.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { type Frame, type Sent, withoutAmazon } from "./amazon.js";
import { contractDirectory, expand } from "./contract.js";

interface Reply {
  status?: number;
  headers?: Record<string, string>;
  /** The text as it comes, or the messages of Amazon's binary form. */
  body: string | Frame[];
}

/** What Pi is asked. What is missing comes from the file's `ask`; a model needs only its differences. */
interface Ask {
  model?: Record<string, unknown>;
  system?: string;
  messages?: unknown[];
  tools?: unknown[];
  /** Options of `streamSimple`. */
  options?: Record<string, unknown>;
}

export interface Question extends Ask {
  name: string;
  /** Recorded: what goes to the provider. */
  request?: { url: string; headers: Record<string, string>; body: unknown };
}

export interface Answer extends Ask {
  name: string;
  reply: Reply;
  /** Recorded: what Pi announces while the answer arrives, as kind, place and text. */
  changes?: unknown[][];
  /** Recorded: the message it ends with. */
  message?: Record<string, unknown>;
}

export interface ExchangeFile {
  about: string;
  /** The key that Pi gets. */
  key: string;
  /** What the clock says, in milliseconds. */
  now: number;
  ask: Ask;
  /** The response that ends a question whose answer does not matter. */
  reply: Reply;
  questions: Question[];
  answers: Answer[];
}

export const exchangesDirectory = join(contractDirectory, "exchanges");
const pi = fileURLToPath(new URL("../../../web/node_modules/@earendil-works/pi-ai/dist/compat.js", import.meta.url));

export const exchangeNames = (): string[] => readdirSync(exchangesDirectory).filter((name) => name.endsWith(".json")).map((name) => name.slice(0, -5)).sort();
export const exchangePath = (name: string): string => join(exchangesDirectory, `${name}.json`);
export const readExchanges = (name: string): ExchangeFile => JSON.parse(readFileSync(exchangePath(name), "utf8"));

/** Headers that say something about the library or the connection, not about the question. */
const noise = /^(x-stainless-.*|user-agent|accept|accept-.*|content-length|host|connection|anthropic-dangerous-.*|x-goog-api-client|sec-.*|amz-sdk-.*|x-amz-user-agent)$/;

/** Lets Pi ask one question, and gives it the reply. */
async function converse(file: ExchangeFile, item: Ask, reply: Reply) {
  const { streamSimple } = await import(pathToFileURL(pi).href);
  let request: Question["request"];
  const respond = ({ url, headers, body }: Sent) => {
    const own = headers.filter(([name]) => !noise.test(name)).sort(([one], [other]) => (one < other ? -1 : 1));
    request = { url, headers: Object.fromEntries(own), body: JSON.parse(body) };
    const kind = typeof reply.body === "string" ? "text/event-stream" : "application/vnd.amazon.eventstream";
    return { status: reply.status ?? 200, headers: { "content-type": kind, ...reply.headers }, body: reply.body };
  };
  const answer = async (input: RequestInfo | URL, init?: RequestInit) => {
    const sent = new Request(input, init);
    const { body, ...rest } = respond({ url: sent.url, headers: [...sent.headers], body: await sent.text() });
    return new Response(body as string, rest);
  };
  const { fetch } = globalThis;
  const clock = Date.now;
  globalThis.fetch = answer as typeof fetch;
  Date.now = () => file.now;
  const ask = expand({ ...file.ask, ...item, model: { ...file.ask.model, ...item.model } }) as Required<Ask>;
  const lead = async () => {
    const context = { ...(ask.system ? { systemPrompt: ask.system } : {}), messages: ask.messages, ...(ask.tools ? { tools: ask.tools } : {}) };
    const changes: unknown[][] = [];
    const stream = streamSimple(ask.model, context, { apiKey: file.key, fetch: answer, ...ask.options });
    for await (const { type, contentIndex, delta } of stream) {
      if (contentIndex !== undefined) changes.push([type, contentIndex, ...(delta === undefined ? [] : [delta])]);
    }
    const message = await stream.result();
    // Pi numbers the calls that Google left without an id over its whole life; here each answer begins with 1.
    let number = 0;
    for (const part of message.content) {
      if (part.type === "toolCall") part.id = part.id.replace(new RegExp(`(_${file.now}_)\\d+$`), (_: string, name: string) => name + String(++number));
    }
    // Pi's own notes about a failure at Amazon, which Keating never reads.
    delete message.diagnostics;
    return JSON.parse(JSON.stringify({ request, changes, message }));
  };
  try {
    return await (ask.model.api === "bedrock-converse-stream" ? withoutAmazon(pi, respond, lead) : lead());
  } finally {
    globalThis.fetch = fetch;
    Date.now = clock;
  }
}

export async function askQuestion(file: ExchangeFile, item: Question): Promise<Pick<Question, "request">> {
  const { request } = await converse(file, item, file.reply);
  return { request };
}

export async function readAnswer(file: ExchangeFile, item: Answer): Promise<Pick<Answer, "changes" | "message">> {
  const { changes, message } = await converse(file, item, item.reply);
  return { changes, message };
}
