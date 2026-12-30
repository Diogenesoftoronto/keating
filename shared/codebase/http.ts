/** What the sources share when they read a forge over HTTP: patience, manners, and replies that cannot outgrow a limit. */
import { RepoSourceError } from "./source.js";

/** The part of a `fetch` response a source reads. */
export interface FetchResponse {
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
  /** The reply as it arrives. Every runtime's own response has it; without it a source falls back to `text`, which cannot carry an archive. */
  body?: ReadableStream<Uint8Array> | null;
}

/** The part of `fetch` a source uses. Any runtime's own `fetch` fits. */
export type FetchLike = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string; redirect?: "error"; signal?: AbortSignal }) => Promise<FetchResponse>;

/**
 * A `fetch` that asks for the same thing once. Reading both sides of a change
 * opens one repository three times, and each time would ask whose it is. What a
 * server says about a repository is kept, its files are not, and nobody notices
 * when a branch moves: make one for a piece of work, and drop it afterwards.
 */
export function askOnce<R extends FetchResponse & { clone(): FetchResponse }>(send: (...request: Parameters<FetchLike>) => Promise<R>): typeof send {
  const answers = new Map<string, R>();
  // Runtimes disagree about the type of a clone, but it is always what it was made from.
  const copy = (answer: R) => answer.clone() as R;
  return async (url, init) => {
    const question = JSON.stringify([url, init?.headers, init?.body]);
    const held = answers.get(question);
    if (held) return copy(held);
    const answer = await send(url, init);
    if (answer.ok && answer.headers.get("content-type")?.startsWith("application/json")) answers.set(question, copy(answer));
    return answer;
  };
}

export type Json = Record<string, unknown>;

export function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function textOf(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export function encodePath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

/** Waits, or rejects as soon as `signal` aborts. */
export function pause(milliseconds: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const stop = () => { clearTimeout(timer); reject(signal!.reason); };
    const timer = setTimeout(() => { signal?.removeEventListener("abort", stop); resolve(); }, milliseconds);
    signal?.addEventListener("abort", stop, { once: true });
  });
}

/** Runs `work` once and shares the result; a failure is forgotten so the caller can try again. */
export function once<T>(work: (signal?: AbortSignal) => Promise<T>): (signal?: AbortSignal) => Promise<T> {
  let running: Promise<T> | null = null;
  return (signal) => {
    if (!running) {
      const attempt = work(signal);
      running = attempt;
      attempt.catch(() => { if (running === attempt) running = null; });
    }
    return running;
  };
}

/** How long a server may take to start answering, and then to send the next part of a long reply. */
export const PATIENCE_MS = 15_000;
/** Most bytes of an ordinary reply, such as a list of commits or one file. Anyone can run a knot or a seed. */
export const MAX_REPLY_BYTES = 48 * 1024 * 1024;

export interface AskOptions {
  /** Who is asked, as the start of a sentence: "The knot knot1.tangled.sh". */
  who: string;
  /** The server's name, for forges that have many. */
  host: string;
  signal?: AbortSignal;
  /** Milliseconds to wait for an answer to begin. */
  patience?: number;
  /** Pauses before trying again when the connection or the server fails. */
  retries?: readonly number[];
  /** A question in JSON, for a server that takes long ones only this way. It is sent as a POST. */
  body?: string;
  /** For a server that anyone can run: it must not send the question on, to a machine in the network of whoever asks. */
  redirect?: "error";
}

/** One question to a server that may be slow, busy or gone, asked again only where a failure came quickly. Resolves with any answer that is not the server's own failure. */
export async function ask(send: FetchLike, url: string, options: AskOptions): Promise<FetchResponse> {
  const { who, host, signal, patience = PATIENCE_MS, retries = [], body, redirect } = options;
  for (let attempt = 0; ; attempt += 1) {
    signal?.throwIfAborted();
    let failure: RepoSourceError;
    const request = new AbortController();
    // Kept after the answer begins: leaving the page must also end a reply that is still arriving.
    signal?.addEventListener("abort", () => request.abort(signal.reason), { once: true });
    const timer = setTimeout(() => request.abort(new Error("No answer in time.")), patience);
    try {
      const response = await send(url, { signal: request.signal, ...(redirect ? { redirect } : {}), ...(body === undefined ? {} : { method: "POST", body, headers: { "Content-Type": "application/json" } }) });
      if (response.status === 429) throw rateLimited(response, who, host);
      if (response.status < 500) return response;
      failure = new RepoSourceError({ code: "network", status: response.status, host }, `${who} answered with an error (${response.status}).`);
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof RepoSourceError) throw error;
      failure = new RepoSourceError({ code: "network", status: null, host }, `${who} did not answer.`);
    } finally {
      clearTimeout(timer);
    }
    const delay = request.signal.aborted ? undefined : retries[attempt];
    if (delay === undefined) throw failure;
    await pause(delay, signal);
  }
}

function rateLimited(response: FetchResponse, who: string, host: string): RepoSourceError {
  const wait = Number(response.headers.get("retry-after") ?? NaN);
  const reset = Number(response.headers.get("ratelimit-reset") ?? NaN);
  // `ratelimit-reset` counts seconds from now, or names a moment, depending on who sends it.
  const seconds = Number.isFinite(wait) ? wait : Number.isFinite(reset) && reset > 0 ? reset > 1e9 ? reset - Date.now() / 1000 : reset : null;
  return new RepoSourceError({ code: "rate_limited", resetAt: seconds === null ? null : Date.now() + Math.max(0, seconds) * 1000, authenticated: false, host }, `${who} is asking visitors to slow down.`);
}

/** The parts of a reply as they arrive. Ends with a typed error when they stop coming, or pass `limit` bytes. */
export async function* parts(response: FetchResponse, options: Pick<AskOptions, "who" | "host" | "signal" | "patience"> & { limit: number }): AsyncGenerator<Uint8Array> {
  const { who, host, signal, patience = PATIENCE_MS, limit } = options;
  const tooLarge = () => new RepoSourceError({ code: "too_large" }, `${who} sent more than Keating reads into a page.`);
  if (Number(response.headers.get("content-length") ?? 0) > limit) throw tooLarge();
  if (!response.body) {
    const bytes = new TextEncoder().encode(await response.text());
    if (bytes.length > limit) throw tooLarge();
    yield bytes;
    return;
  }
  const reader = response.body.getReader();
  let giveUp: (reason: unknown) => void = () => undefined;
  const over = new Promise<never>((_, reject) => { giveUp = reject; });
  over.catch(() => undefined);
  const left = () => giveUp(signal!.reason);
  signal?.addEventListener("abort", left, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let read = 0;
  try {
    while (true) {
      signal?.throwIfAborted();
      timer = setTimeout(() => giveUp(new Error("Nothing arrived in time.")), patience);
      const next = await Promise.race([reader.read(), over]).catch(() => {
        signal?.throwIfAborted();
        throw new RepoSourceError({ code: "network", status: null, host }, `${who} stopped answering half way.`);
      });
      clearTimeout(timer);
      if (next.done) return;
      read += next.value.length;
      if (read > limit) throw tooLarge();
      yield next.value;
    }
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", left);
    // Also reached when the caller stops early: the rest should not be downloaded.
    void reader.cancel().catch(() => undefined);
  }
}

/** A whole reply, up to `limit` bytes. */
export async function readBytes(response: FetchResponse, options: Pick<AskOptions, "who" | "host" | "signal" | "patience"> & { limit?: number }): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of parts(response, { limit: MAX_REPLY_BYTES, ...options })) chunks.push(chunk);
  if (chunks.length === 1) return chunks[0]!;
  const bytes = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) { bytes.set(chunk, at); at += chunk.length; }
  return bytes;
}

/** Most bytes of a page that says why a server refuses. Whoever runs it could also send one without an end. */
const MAX_REFUSAL_BYTES = 64 * 1024;

/** What a server says next to a refusal; empty when that cannot be read, because not every refusal comes with a reason. */
export async function readRefusal(response: FetchResponse, options: Pick<AskOptions, "who" | "host" | "signal" | "patience">): Promise<string> {
  try { return new TextDecoder().decode(await readBytes(response, { ...options, limit: MAX_REFUSAL_BYTES })); } catch {
    options.signal?.throwIfAborted();
    return "";
  }
}

/** ISO-8601 in UTC, from a date in any zone; null when it is not one. */
export function isoTime(value: unknown): string | null {
  const time = typeof value === "number" ? value * 1000 : typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(time) && Math.abs(time) < 8.64e15 ? new Date(time).toISOString().replace(".000Z", "Z") : null;
}
