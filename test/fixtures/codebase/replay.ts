/** Answers a source's requests from a recording, so that its tests never touch the network. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { FetchLike } from "../../../shared/codebase/http.js";

export interface Reply {
  status?: number;
  headers?: Record<string, string>;
  json?: unknown;
  text?: string;
  /** The body of an archive. */
  base64?: string;
}
/** An `Error` stands for a server that cannot be reached. */
export type Replies = Record<string, Reply | Error>;

export function recorded(name: string): Replies {
  return (JSON.parse(readFileSync(join(import.meta.dir, `${name}.json`), "utf8")) as { replies: Replies }).replies;
}

/** A `fetch` over `replies` by address, and every address it was asked for. `other` answers the rest; by default they are not found. */
export function replay(replies: Replies, other: (url: string) => Reply | Error = () => ({ status: 404, text: "" })) {
  const asked: string[] = [];
  const fetch = async (...[url, init]: Parameters<FetchLike>) => {
    init?.signal?.throwIfAborted();
    asked.push(url);
    const reply = Object.hasOwn(replies, url) ? replies[url]! : other(url);
    if (reply instanceof Error) throw reply;
    const { status = 200, headers, json, text, base64 } = reply;
    const body = base64 !== undefined ? new Uint8Array(Buffer.from(base64, "base64")) : json !== undefined ? JSON.stringify(json) : text ?? "";
    return new Response(body, { status, headers: { ...(json !== undefined ? { "content-type": "application/json" } : {}), ...headers } });
  };
  return { fetch, asked };
}
