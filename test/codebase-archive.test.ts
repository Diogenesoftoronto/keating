/** Reading a whole repository from one archive, and the manners of every request to a server that may be slow, full or hostile. */
import { describe, expect, test } from "bun:test";
import { gzipSync } from "node:zlib";
import fc from "fast-check";
import { readArchive, type ArchiveOptions } from "../shared/codebase/archive.js";
import { ask, isoTime, parts, readBytes, type FetchLike, type FetchResponse } from "../shared/codebase/http.js";
import { isSafeRepoPath, RepoSourceError } from "../shared/codebase/source.js";
import { pax, tar, tarGz, type TarEntry } from "./fixtures/codebase/tar.js";

const WHO = { who: "The seed seed.example.org", host: "seed.example.org" };

/** A reply that arrives in pieces of `size` bytes. */
function arriving(bytes: Uint8Array, size = 1024, headers: Record<string, string> = {}): FetchResponse {
  let at = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (at >= bytes.length) return controller.close();
      controller.enqueue(new Uint8Array(bytes.subarray(at, at + size)));
      at += size;
    },
  });
  return new Response(body, { headers }) as unknown as FetchResponse;
}

const read = (entries: readonly TarEntry[], options: Partial<ArchiveOptions> = {}, format?: "git" | "gnu") => readArchive(arriving(tarGz(entries, format)), { ...WHO, ...options });
const text = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);

async function failure(work: Promise<unknown>): Promise<RepoSourceError> {
  try { await work; } catch (error) { if (error instanceof RepoSourceError) return error; throw error; }
  throw new Error("expected a RepoSourceError");
}

describe("reading an archive", () => {
  test("lists and holds what git archive writes, as Radicle's seeds send it", async () => {
    const { files, held } = await read([
      { name: "pax_global_header", type: "g", body: pax("comment", "a".repeat(40)) },
      { name: "src/", type: "5" },
      { name: "src/main.rs", body: "fn main() {}\n" },
      { name: "README.md", body: "# Ein Größenvergleich\n" },
      { name: "empty.txt" },
    ]);
    expect(files).toEqual([{ path: "README.md", size: 24 }, { path: "empty.txt", size: 0 }, { path: "src/main.rs", size: 13 }]);
    expect(text(held.get("README.md"))).toBe("# Ein Größenvergleich\n");
    expect(text(held.get("src/main.rs"))).toBe("fn main() {}\n");
    expect(held.get("empty.txt")).toHaveLength(0);
  });

  test("takes off the prefix a knot puts in front of every path, and leaves out what lies outside it", async () => {
    const { files, held } = await read([{ name: "r/go.mod", body: "module x\n" }, { name: "elsewhere/x.go", body: "package x\n" }, { name: "r", body: "?" }], { prefix: "r/" }, "gnu");
    expect(files).toEqual([{ path: "go.mod", size: 9 }]);
    expect(text(held.get("go.mod"))).toBe("module x\n");
  });

  test("reads long names in each of the ways they are written", async () => {
    const long = (end: string) => `r/${"folder/".repeat(20)}${end}`;
    const [viaPax, viaGnu, viaFolder] = [long("pax.ts"), long("gnu.ts"), long("split.ts")];
    const posix = await read([
      { name: "short", type: "x", body: `${pax("mtime", "1")}${pax("path", viaPax)}` }, { name: viaPax.slice(0, 100), body: "pax" },
      { name: "split.ts", folder: viaFolder.slice(0, -"/split.ts".length), body: "split" },
      { name: "r/after.ts", body: "after" },
    ], { prefix: "r/" });
    expect(posix.files.map(({ path }) => path)).toEqual(["after.ts", viaPax.slice(2), viaFolder.slice(2)]);
    expect(text(posix.held.get(viaPax.slice(2)))).toBe("pax");
    const gnu = await read([{ name: "././@LongLink", type: "L", body: `${viaGnu}\0` }, { name: viaGnu.slice(0, 100), body: "gnu" }, { name: "r/after.ts", body: "after" }], { prefix: "r/" }, "gnu");
    expect(gnu.files.map(({ path }) => path)).toEqual(["after.ts", viaGnu.slice(2)]);
    expect(text(gnu.held.get(viaGnu.slice(2)))).toBe("gnu");
  });

  test("a GNU header is not read as though its last bytes were part of the name", async () => {
    const { files } = await read([{ name: "r/a.go", folder: "14371573743", body: "package a\n" }], { prefix: "r/" }, "gnu");
    expect(files.map(({ path }) => path)).toEqual(["a.go"]);
  });

  test("lists links and submodules without following them", async () => {
    const { files, held } = await read([
      { name: "link.ts", type: "2" }, { name: "hard.ts", type: "1", size: 400 },
      { name: "vendor-code/", type: "5" }, { name: "lib/", type: "5" }, { name: "lib/deep/", type: "5" }, { name: "lib/deep/a.ts", body: "a" },
    ]);
    expect(files).toEqual([
      { path: "hard.ts", size: 0, link: true }, { path: "lib/deep/a.ts", size: 1 }, { path: "link.ts", size: 0, link: true }, { path: "vendor-code", size: 0, link: true },
    ]);
    expect([...held.keys()]).toEqual(["lib/deep/a.ts"]);
  });

  test("says which files may be run, and keeps those that have no ending", async () => {
    const { files, held } = await read([{ name: "bin/tides", body: "#!/bin/sh\necho high\n", runs: true }, { name: "data/tides", body: "3 5 8\n" }, { name: "src/main.c", body: "int main(void) { return 0; }\n", runs: true }]);
    expect(files).toEqual([{ path: "bin/tides", size: 20, runs: true }, { path: "data/tides", size: 6 }, { path: "src/main.c", size: 29, runs: true }]);
    expect([...held.keys()].sort()).toEqual(["bin/tides", "src/main.c"]);
  });

  test("lists pictures, lockfiles and files with a NUL without keeping them in memory", async () => {
    const { files, held } = await read([
      { name: "logo.png", body: "PNG" }, { name: "Cargo.lock", body: "[[package]]\n" }, { name: "node_modules/x/index.js", body: "x" },
      { name: "data.ts", body: "G\0G" }, { name: "a.ts", body: "ok" },
    ]);
    expect(files).toHaveLength(5);
    expect([...held.keys()]).toEqual(["a.ts"]);
  });

  test("keeps only the folder it was asked for", async () => {
    const { files } = await read([{ name: "docs/", type: "5" }, { name: "docs/a.md", body: "a" }, { name: "docs-old/b.md", body: "b" }, { name: "c.md", body: "c" }], { subpath: "docs" });
    expect(files.map(({ path }) => path)).toEqual(["docs/a.md"]);
  });

  test("never hands out a path that could leave the repository", async () => {
    const { files, held } = await read(["../up.ts", "/etc/passwd", "a/../../b.ts", "a\\b.ts", "a//b.ts", "./c.ts", "bell\u0007.ts", "fine.ts"].map((name) => ({ name, body: "x" })));
    expect(files.map(({ path }) => path)).toEqual(["fine.ts"]);
    expect([...held.keys()]).toEqual(["fine.ts"]);
    const renamed = await read([{ name: "short", type: "x", body: pax("path", "../../escape.ts") }, { name: "escape.ts", body: "x" }]);
    expect(renamed.files).toEqual([]);
  });

  test("gives the same answer however the bytes are cut up on the way", async () => {
    const entries = [
      { name: "pax_global_header", type: "g", body: pax("comment", "b".repeat(40)) }, { name: "a/", type: "5" },
      { name: "a/one.ts", body: "1".repeat(511) }, { name: "a/two.ts", body: "2".repeat(512) }, { name: "a/three.ts", body: "3".repeat(1025) }, { name: "four.ts", body: "é\n" },
    ];
    const whole = await read(entries);
    expect(whole.files).toHaveLength(4);
    await fc.assert(fc.asyncProperty(fc.integer({ min: 1, max: 700 }), async (size) => {
      expect(await readArchive(arriving(tarGz(entries), size), WHO)).toEqual(whole);
    }), { numRuns: 40 });
  });

  test("random bytes, unzipped or not, are refused with a typed error or read as safe paths", async () => {
    await fc.assert(fc.asyncProperty(fc.uint8Array({ maxLength: 3000 }), fc.boolean(), async (bytes, zipped) => {
      try {
        const { files } = await readArchive(arriving(zipped ? gzipSync(bytes) : bytes), WHO);
        expect(files.every(({ path }) => isSafeRepoPath(path))).toBe(true);
      } catch (error) {
        expect(error).toBeInstanceOf(RepoSourceError);
        expect((error as RepoSourceError).detail).toEqual({ code: "invalid_response", host: WHO.host });
      }
    }), { numRuns: 200 });
  });

  test("an archive cut short, damaged, or replaced by a web page is refused, not half read", async () => {
    const entries = [{ name: "a.ts", body: "x".repeat(5000) }, { name: "b.ts", body: "y" }];
    const zipped = tarGz(entries);
    const damaged = tar(entries);
    damaged[3] = 0x7a;
    const lying = tar([{ name: "a.ts", body: "x", size: 9_000_000 }]);
    for (const bytes of [zipped.subarray(0, zipped.length - 12), gzipSync(tar(entries).subarray(0, 3000)), gzipSync(damaged), gzipSync(lying), Buffer.from("<!doctype html><title>502</title>")]) {
      expect((await failure(readArchive(arriving(bytes), WHO))).detail).toEqual({ code: "invalid_response", host: WHO.host });
    }
  });

  test("stops at its limits: bytes sent, bytes unpacked and files listed", async () => {
    const many = Array.from({ length: 30 }, (_, at) => ({ name: `f${at}.ts`, body: `export const n${at} = ${at};\n` }));
    expect((await failure(read(many, { limits: { files: 20 } }))).detail).toEqual({ code: "too_large" });
    const bomb = [{ name: "zeros.txt", body: "0".repeat(4_000_000) }];
    expect((await failure(read(bomb, { limits: { unpacked: 1_000_000 } }))).detail).toEqual({ code: "too_large" });
    expect((await failure(readArchive(arriving(tarGz(many)), { ...WHO, limits: { download: 100 } }))).detail).toEqual({ code: "too_large" });
    // Said before the first byte, so nothing is downloaded for nothing.
    expect((await failure(readArchive(arriving(tarGz(many), 1024, { "content-length": "999999999" }), WHO))).detail).toEqual({ code: "too_large" });
  });

  test("lists what it has no room to hold, so that it can be fetched by itself", async () => {
    const entries = [{ name: "a.ts", body: "a".repeat(60) }, { name: "b.ts", body: "b".repeat(60) }, { name: "c.ts", body: "c".repeat(20) }, { name: "big.ts", body: "d".repeat(500) }];
    const { files, held } = await read(entries, { limits: { heldFile: 100, held: 100 } });
    expect(files).toHaveLength(4);
    expect([...held.keys()]).toEqual(["a.ts", "c.ts"]);
  });

  test("a connection that breaks or falls silent half way is the server's fault, by name", async () => {
    const bytes = new Uint8Array(tarGz([{ name: "a.ts", body: "x" }]));
    const breaking = new Response(new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(bytes.slice(0, 30)); controller.error(new TypeError("network error")); } }));
    const silent = new Response(new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(bytes.slice(0, 30)); } }));
    for (const response of [breaking, silent]) {
      const error = await failure(readArchive(response as unknown as FetchResponse, { ...WHO, patience: 30 }));
      expect(error.detail).toEqual({ code: "network", status: null, host: WHO.host });
      expect(error.message).toBe("The seed seed.example.org stopped answering half way.");
    }
  });

  test("leaving the page ends the download at once, with the page's own reason", async () => {
    let cancelled = false;
    const leaving = new AbortController();
    const endless = new Response(new ReadableStream<Uint8Array>({ async pull(controller) { await Bun.sleep(1); controller.enqueue(new Uint8Array(gzipSync(Buffer.alloc(2000, 1)).subarray(0, 10))); }, cancel() { cancelled = true; } }));
    const reading = readArchive(endless as unknown as FetchResponse, { ...WHO, signal: leaving.signal });
    leaving.abort(new Error("left the page"));
    await expect(reading).rejects.toThrow("left the page");
    await Bun.sleep(5);
    expect(cancelled).toBe(true);
  });
});

describe("asking a server", () => {
  const reply = (status: number, headers: Record<string, string> = {}) => new Response(status === 204 ? null : "{}", { status, headers }) as unknown as FetchResponse;

  test("hands back every answer that is not the server's own failure", async () => {
    for (const status of [200, 204, 400, 403, 404]) expect((await ask(async () => reply(status), "https://seed.example.org/", WHO)).status).toBe(status);
  });

  test("names the server that failed, after trying again only where that was asked for", async () => {
    let calls = 0;
    const failing: FetchLike = async () => { calls += 1; return reply(502); };
    expect((await failure(ask(failing, "https://seed.example.org/", WHO))).detail).toEqual({ code: "network", status: 502, host: WHO.host });
    expect(calls).toBe(1);
    await failure(ask(failing, "https://seed.example.org/", { ...WHO, retries: [1, 1] }));
    expect(calls).toBe(4);
    const recovering: FetchLike = async () => { calls += 1; if (calls < 6) throw new TypeError("offline"); return reply(200); };
    expect((await ask(recovering, "https://seed.example.org/", { ...WHO, retries: [1] })).status).toBe(200);
  });

  test("gives up on a server that never answers", async () => {
    const silent: FetchLike = (_, init) => new Promise((_resolve, refuse) => { init!.signal!.addEventListener("abort", () => refuse(init!.signal!.reason)); });
    const error = await failure(ask(silent, "https://seed.example.org/", { ...WHO, patience: 20 }));
    expect(error.detail).toEqual({ code: "network", status: null, host: WHO.host });
    expect(error.message).toBe("The seed seed.example.org did not answer.");
  });

  test("a busy server is left alone, and says when to come back", async () => {
    let calls = 0;
    const until = async (headers: Record<string, string>) => {
      const { detail } = await failure(ask(async () => { calls += 1; return reply(429, headers); }, "https://seed.example.org/", { ...WHO, retries: [1, 1] }));
      if (detail.code !== "rate_limited") throw new Error(detail.code);
      return detail.resetAt === null ? null : Math.round((detail.resetAt - Date.now()) / 1000);
    };
    expect(await until({ "retry-after": "30" })).toBe(30);
    expect(await until({ "ratelimit-reset": "12" })).toBe(12);
    expect(await until({ "ratelimit-reset": String(Math.round(Date.now() / 1000) + 45) })).toBeWithin(43, 47);
    expect(await until({})).toBeNull();
    expect(calls).toBe(4);
  });

  test("leaving the page stops a request, and a pause before the next one", async () => {
    const leaving = new AbortController();
    const waiting = ask(async () => reply(503), "https://seed.example.org/", { ...WHO, retries: [60_000], signal: leaving.signal });
    await Bun.sleep(5);
    leaving.abort(new Error("left the page"));
    await expect(waiting).rejects.toThrow("left the page");
    await expect(ask(async () => reply(200), "https://seed.example.org/", { ...WHO, signal: leaving.signal })).rejects.toThrow("left the page");
  });

  test("reads a reply whole, up to a limit", async () => {
    const bytes = new TextEncoder().encode("héllo ".repeat(500));
    expect(text(await readBytes(arriving(bytes, 7), WHO))).toBe("héllo ".repeat(500));
    expect((await failure(readBytes(arriving(bytes, 7), { ...WHO, limit: 100 }))).detail).toEqual({ code: "too_large" });
    // A runtime without streams still has the text.
    const plain: FetchResponse = { ok: true, status: 200, headers: { get: () => null }, text: async () => "plain" };
    expect(text(await readBytes(plain, WHO))).toBe("plain");
    expect((await failure(readBytes(plain, { ...WHO, limit: 3 }))).detail).toEqual({ code: "too_large" });
  });

  test("a reader who stops early stops the download too", async () => {
    let cancelled = false;
    const endless = new Response(new ReadableStream<Uint8Array>({ pull(controller) { controller.enqueue(new Uint8Array(10)); }, cancel() { cancelled = true; } }));
    for await (const chunk of parts(endless as unknown as FetchResponse, { ...WHO, limit: 1000 })) { expect(chunk).toHaveLength(10); break; }
    expect(cancelled).toBe(true);
  });

  test("dates from any zone become one form", () => {
    expect(isoTime("2026-12-01T09:30:00+09:00")).toBe("2026-12-01T00:30:00Z");
    expect(isoTime(1_700_000_000)).toBe("2023-11-14T22:13:20Z");
    for (const value of ["yesterday", "", null, undefined, {}, NaN, 1e20]) expect(isoTime(value)).toBeNull();
  });
});
