/** A made-up GitHub with one repository on it. It answers what a source asks over the network, and nobody in it is real. */
import { createHash } from "node:crypto";
import type { FetchLike } from "../../../shared/codebase/http.js";
import { patchOf } from "./patch.js";

type Files = Readonly<Record<string, string>>;
export interface MadeState { message: string; on: string; by?: string; /** Every file there is then. */ files: Files }
export interface MadePull { title: string; body?: string; /** Positions of commits: where it left, and its newest. */ from: number; to: number }

export interface MadeHub {
  /** One after the other, oldest first. The last is the newest of `main`. */
  commits: MadeState[];
  /** Other branches and tags, with the position of their commit. */
  refs?: Record<string, number>;
  pulls?: Record<number, MadePull>;
  description?: string;
  license?: string;
  /** Questions to the API that it still answers. */
  left?: number;
  /** When it answers again, in seconds since 1970. */
  resetAt?: number;
  /** Hands over what many commits changed at once, as GitHub does when it is asked for a comparison as patches. */
  givesPatches?: boolean;
  /** Too many files for one list. */
  isHuge?: boolean;
}

const hash = (text: string) => createHash("sha1").update(text).digest("hex");
const API = "https://api.github.com";
const RAW = "https://raw.githubusercontent.com";

function changed(before: Files, after: Files) {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].sort().flatMap((filename) => {
    const [old, fresh] = [before[filename], after[filename]];
    if (old === fresh) return [];
    const patch = patchOf(old ?? "", fresh ?? "");
    const signs = patch.split("\n").map((line) => line[0]);
    return [{ filename, status: old === undefined ? "added" : fresh === undefined ? "removed" : "modified", additions: signs.filter((sign) => sign === "+").length, deletions: signs.filter((sign) => sign === "-").length, patch }];
  });
}

/** Opens `hub` at `owner/name`. What `hub` holds may change between two questions, as a real repository does. */
export function madeGitHub(name: string, hub: MadeHub) {
  const asked: Array<{ url: string; token: string | null }> = [];
  const idOf = (at: number) => hash(`${name} ${at} ${hub.commits[at]!.message}`);
  const commitAt = (at: number) => {
    const { message, on, by = "Mira Olsen" } = hub.commits[at]!;
    const person = { name: by, date: on };
    return { sha: idOf(at), html_url: `https://github.com/${name}/commit/${idOf(at)}`, commit: { message, author: person, committer: person }, parents: at ? [{ sha: idOf(at - 1) }] : [], files: changed(at ? hub.commits[at - 1]!.files : {}, hub.commits[at]!.files) };
  };
  const find = (ref: string) => ref === "HEAD" || ref === "main" ? hub.commits.length - 1 : hub.refs?.[ref] ?? hub.commits.findIndex((_, at) => idOf(at).startsWith(ref));
  const reply = (status: number, body: unknown, headers: Record<string, string> = {}) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { ...(typeof body === "string" ? {} : { "content-type": "application/json; charset=utf-8" }), ...headers } });
  const missing = () => reply(404, { message: "Not Found" });

  /** A series of commits as git writes it for a mailbox, oldest first. */
  const mailbox = (from: number, to: number) => hub.commits.slice(from + 1, to + 1).map(({ message, by = "Mira Olsen" }, position) => [
    `From ${idOf(from + 1 + position)} Mon Sep 17 00:00:00 2001`, `From: ${by} <someone@example.org>`, "Date: Mon, 2 Nov 2026 10:00:00 +0000", `Subject: [PATCH] ${message.split("\n")[0]}`, "", "---",
    ...commitAt(from + 1 + position).files.flatMap(({ filename, status, patch }) => [`diff --git a/${filename} b/${filename}`, ...(status === "added" ? ["new file mode 100644"] : status === "removed" ? ["deleted file mode 100644"] : []), `--- ${status === "added" ? "/dev/null" : `a/${filename}`}`, `+++ ${status === "removed" ? "/dev/null" : `b/${filename}`}`, patch]),
    "-- ", "2.51.0", "",
  ].join("\n")).join("\n");

  const answer = (path: string, asPatch: boolean): Response => {
    if (path === "") {
      const [login, repo] = name.split("/");
      return reply(200, { name: repo, owner: { login }, default_branch: "main", description: hub.description ?? null, homepage: "", license: hub.license ? { spdx_id: hub.license } : null });
    }
    const [, newest] = /^\/commits\?(?:.*&)?sha=([0-9a-f]{40})/.exec(path) ?? [];
    const most = Number(/[?&]per_page=(\d+)/.exec(path)?.[1] ?? 30);
    if (newest) return reply(200, hub.commits.slice(0, find(newest) + 1).map((_, at) => commitAt(at)).reverse().slice(0, most));
    const [, commit] = /^\/commits\/(.+)$/.exec(path) ?? [];
    if (commit) { const at = find(decodeURIComponent(commit)); return at < 0 ? missing() : reply(200, commitAt(at)); }
    const [, tree, folder = "", deep] = /^\/git\/trees\/([0-9a-f]{40})(?::([^?]+))?(\?recursive=1)?$/.exec(path) ?? [];
    if (tree) {
      const files = hub.commits[find(tree)]?.files;
      const start = folder ? `${decodeURIComponent(folder)}/` : "";
      const inside = Object.entries(files ?? {}).filter(([file]) => file.startsWith(start)).map(([file, text]) => [file.slice(start.length), text] as const);
      if (!inside.length) return missing();
      const blobs = inside.filter(([file]) => deep || !file.includes("/")).map(([file, text]) => ({ path: file, mode: "100644", type: "blob", sha: hash(text), size: Buffer.byteLength(text) }));
      const folders = [...new Set(inside.flatMap(([file]) => file.includes("/") ? [file.split("/")[0]!] : []))].map((one) => ({ path: one, mode: "040000", type: "tree", sha: hash(one) }));
      return reply(200, { sha: tree, truncated: Boolean(deep && hub.isHuge), tree: [...folders, ...blobs] });
    }
    const pull = hub.pulls?.[Number(/^\/pulls\/(\d+)$/.exec(path)?.[1])];
    if (pull) return reply(200, { title: pull.title, body: pull.body ?? null, state: "open", merged_at: null, created_at: hub.commits[pull.to]!.on, user: { login: "mira" }, base: { sha: idOf(hub.commits.length - 1) }, head: { sha: idOf(pull.to) } });
    const [, base, head] = /^\/compare\/([0-9a-f]{40})\.\.\.([0-9a-f]{40})$/.exec(path) ?? [];
    const [first, last] = [base, head].map((sha) => sha ? find(sha) : -1) as [number, number];
    if (asPatch && first >= 0 && last > first) return reply(200, mailbox(first, last));
    const compared = Object.values(hub.pulls ?? {}).find(({ to }) => base === idOf(hub.commits.length - 1) && head === idOf(to));
    if (compared) return reply(200, { merge_base_commit: { sha: idOf(compared.from) }, files: changed(hub.commits[compared.from]!.files, hub.commits[compared.to]!.files), commits: hub.commits.slice(compared.from + 1, compared.to + 1).map((_, at) => commitAt(compared.from + 1 + at)) });
    return missing();
  };

  const fetch = (async (...[url, init]: Parameters<FetchLike>) => {
    init?.signal?.throwIfAborted();
    asked.push({ url, token: init?.headers?.Authorization ?? null });
    if (url.startsWith(`${RAW}/${name}/`)) {
      const [, sha, path] = /^([0-9a-f]{40})\/(.+)$/.exec(url.slice(RAW.length + name.length + 2)) ?? [];
      const text = hub.commits[sha ? find(sha) : -1]?.files[decodeURIComponent(path ?? "")];
      return text === undefined ? missing() : reply(200, text);
    }
    // What is left is told for nothing.
    if (url === `${API}/rate_limit`) return reply(200, { resources: { core: { remaining: Math.max(0, hub.left ?? 60), limit: 60, reset: hub.resetAt ?? 0 } } });
    if (!url.startsWith(`${API}/repos/${name}`)) return missing();
    if (hub.left !== undefined && (hub.left -= 1) < 0) return reply(403, { message: "API rate limit exceeded" }, { "x-ratelimit-remaining": "0", ...(hub.resetAt ? { "x-ratelimit-reset": String(hub.resetAt) } : {}) });
    return answer(url.slice(API.length + 7 + name.length), hub.givesPatches === true && init?.headers?.Accept?.includes("patch") === true);
  }) as FetchLike;
  /** What was asked since the last time: the questions that count, and the files. */
  const since = () => { const all = asked.splice(0); return { questions: all.filter(({ url }) => url.startsWith(`${API}/repos/`)).length, files: all.filter(({ url }) => url.startsWith(RAW)).map(({ url }) => url.split("/").slice(6).join("/")), tokens: [...new Set(all.map(({ token }) => token))] }; };
  return { fetch, since, idOf };
}
