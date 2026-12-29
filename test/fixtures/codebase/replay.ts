/** Answers a source's requests from a recording, so that its tests never touch the network. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { FetchLike } from "../../../shared/codebase/http.js";
import { tarGz } from "./tar.js";

export interface Reply {
  status?: number;
  headers?: Record<string, string>;
  json?: unknown;
  text?: string;
  /** The body of an archive. */
  base64?: string;
  /** An archive, given as the paths in it and how many lines each has. */
  archive?: Array<[path: string, lines: number]>;
  /** A series of patches, given as what each commit changed: path, earlier path, lines added, lines removed, and 1 for a new file. */
  patches?: Array<[sha: string, files: Array<[path: string, from: string | null, added: number, removed: number, isNew: number]>]>;
}
/** An `Error` stands for a server that cannot be reached. */
export type Replies = Record<string, Reply | Error>;

export function recorded(name: string): Replies {
  return (JSON.parse(readFileSync(join(import.meta.dir, `${name}.json`), "utf8")) as { replies: Replies }).replies;
}

/** The series as git writes it for a mailbox, oldest first, with the lines themselves left empty. */
function mailbox(patches: NonNullable<Reply["patches"]>): string {
  return patches.map(([sha, files], at) => [
    `From ${sha} Mon Sep 17 00:00:00 2001`, "From: Someone <someone@example.org>", "Date: Mon, 2 Nov 2026 10:00:00 +0000", `Subject: [PATCH ${at + 1}/${patches.length}] A change`, "", "---",
    ...files.flatMap(([path, from, added, removed, isNew]) => [
      `diff --git a/${from ?? path} b/${path}`, ...(isNew ? ["new file mode 100644"] : from ? [`rename from ${from}`, `rename to ${path}`] : []),
      ...(added || removed ? [`--- ${isNew ? "/dev/null" : `a/${from ?? path}`}`, `+++ b/${path}`, `@@ -${removed ? 1 : 0},${removed} +${added ? 1 : 0},${added} @@`, ...Array<string>(removed).fill("-"), ...Array<string>(added).fill("+")] : []),
    ]),
    "-- ", "2.50.0", "",
  ].join("\n")).join("\n");
}

/** A `fetch` over `replies` by address, and every address it was asked for. A question sent in a body is known by its address, a space and the body. `other` answers the rest; by default they are not found. */
export function replay(replies: Replies, other: (url: string) => Reply | Error = () => ({ status: 404, text: "" })) {
  const asked: string[] = [];
  const fetch = async (...[url, init]: Parameters<FetchLike>) => {
    init?.signal?.throwIfAborted();
    const question = init?.body === undefined ? url : `${url} ${init.body}`;
    asked.push(question);
    const reply = Object.hasOwn(replies, question) ? replies[question]! : other(question);
    if (reply instanceof Error) throw reply;
    const { status = 200, headers, json, text, base64, archive, patches } = reply;
    const body = archive ? new Uint8Array(tarGz(archive.map(([path, lines]) => ({ name: `r/${path}`, body: "line\n".repeat(lines) })), "gnu")) : patches ? mailbox(patches) : base64 !== undefined ? new Uint8Array(Buffer.from(base64, "base64")) : json !== undefined ? JSON.stringify(json) : text ?? "";
    return new Response(body, { status, headers: { ...(json !== undefined ? { "content-type": "application/json" } : {}), ...headers } });
  };
  return { fetch, asked };
}
