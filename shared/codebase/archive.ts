/**
 * Reading a repository from one `.tar.gz`, as it arrives. An archive costs a
 * forge one request where a file at a time would cost hundreds. It comes from a
 * server anyone may run, so nothing in it is trusted: paths are checked, and the
 * download, the unpacked size and what is held in memory all have limits.
 */
import { classifyPath } from "./classify.js";
import { compareText } from "./hash.js";
import { parts, type AskOptions, type FetchResponse } from "./http.js";
import { isSafeRepoPath, isUnderSubpath, RepoSourceError, type RepoFileEntry } from "./source.js";
import { ANALYSED_CATEGORIES } from "./types.js";

export interface ArchiveLimits {
  /** Bytes to download. */
  download: number;
  /** Bytes after unpacking, whether or not they are kept. */
  unpacked: number;
  /** Files listed. */
  files: number;
  /** Bytes of one file to hold, and of all of them. */
  heldFile: number;
  held: number;
}

export const ARCHIVE_LIMITS: Readonly<ArchiveLimits> = {
  download: 100 * 1024 * 1024, unpacked: 1024 * 1024 * 1024, files: 100_000, heldFile: 1024 * 1024, held: 96 * 1024 * 1024,
};

export interface RepoArchive {
  files: RepoFileEntry[];
  /**
   * The bytes of the text files an index may read, by path. The others are only
   * listed: lockfiles, images, vendored code and files over the limits take
   * memory that a phone does not have, and one can still be asked for by itself.
   */
  held: ReadonlyMap<string, Uint8Array>;
}

export interface ArchiveOptions extends Pick<AskOptions, "who" | "host" | "signal" | "patience"> {
  /** What the server put in front of every path, such as `r/`. */
  prefix?: string;
  /** Keep only what lies under this directory. */
  subpath?: string;
  limits?: Partial<ArchiveLimits>;
}

const ANALYSED: ReadonlySet<string> = new Set(ANALYSED_CATEGORIES);
const BLOCK = 512;
/** Long names travel as small files of their own. */
const MAX_NAME_BYTES = 64 * 1024;
/** Git calls a file binary when there is a NUL this early in it. */
const BINARY_WITHIN = 8000;

/** Unzips a stream. The first thing to fail, the download or the unzipping, is what the reader hears about. */
async function* gunzip(chunks: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
  const unzip = new DecompressionStream("gzip");
  const writer = unzip.writable.getWriter();
  const reader = (unzip.readable as ReadableStream<Uint8Array>).getReader();
  let cause: unknown;
  const fed = (async () => {
    try {
      for await (const chunk of chunks) await writer.write(chunk as Uint8Array<ArrayBuffer>);
      await writer.close();
    } catch (error) {
      cause ??= error;
      await writer.abort(error).catch(() => undefined);
    }
  })();
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      yield next.value;
    }
    await fed;
    if (cause) throw cause;
  } catch (error) {
    await fed;
    throw cause ?? error;
  } finally {
    void reader.cancel().catch(() => undefined);
  }
}

const field = (header: Uint8Array, start: number, length: number): Uint8Array => {
  const end = header.indexOf(0, start);
  return header.subarray(start, end === -1 || end > start + length ? start + length : end);
};
const octal = (header: Uint8Array, start: number, length: number): number => {
  const digits = String.fromCharCode(...field(header, start, length)).trim();
  return /^[0-7]*$/.test(digits) ? Number.parseInt(digits || "0", 8) : NaN;
};

/** The two records of a pax header that matter here. Each is "<length> <key>=<value>\n". */
function paxRecords(bytes: Uint8Array, decoder: TextDecoder): { path?: string; size?: number } {
  const found: { path?: string; size?: number } = {};
  for (let at = 0; at < bytes.length;) {
    const space = bytes.indexOf(0x20, at);
    const length = space === -1 ? NaN : Number(decoder.decode(bytes.subarray(at, space)));
    if (!Number.isSafeInteger(length) || length < 5 || at + length > bytes.length) break;
    const record = decoder.decode(bytes.subarray(space + 1, at + length - 1));
    const equals = record.indexOf("=");
    if (record.slice(0, equals) === "path") found.path = record.slice(equals + 1);
    if (record.slice(0, equals) === "size") found.size = Number(record.slice(equals + 1));
    at += length;
  }
  return found;
}

/** Reads the archive a forge answered with. Rejects with a `RepoSourceError` when it is broken or too large. */
export async function readArchive(response: FetchResponse, options: ArchiveOptions): Promise<RepoArchive> {
  const { prefix = "", subpath = "", who, host } = options;
  const limits = { ...ARCHIVE_LIMITS, ...options.limits };
  const decoder = new TextDecoder();
  const broken = () => new RepoSourceError({ code: "invalid_response", host }, `${who} sent an archive that cannot be read.`);
  const tooLarge = () => new RepoSourceError({ code: "too_large" }, "This repository is larger than Keating downloads into a page.");
  const files = new Map<string, RepoFileEntry>();
  const held = new Map<string, Uint8Array>();
  /** Directories with nothing in them so far. Git has no empty ones, so those left at the end are submodules. */
  const bare = new Set<string>();
  let heldBytes = 0;

  const header = new Uint8Array(BLOCK);
  let filled = 0;
  let ended = false;
  /** The entry being read, and how much of it and of the padding after it is still to come. */
  let entry: { name: string; type: string; size: number; runs: boolean } | undefined;
  let content: Uint8Array | null = null;
  let left = 0;
  let padding = 0;
  /** Set by a long-name entry for the one that follows it. */
  let next: { path?: string; size?: number } = {};

  const add = (path: string, file?: RepoFileEntry) => {
    if (files.size + bare.size >= limits.files) throw tooLarge();
    if (file) files.set(path, file);
    else if (!files.has(path)) bare.add(path);
    for (let slash = path.lastIndexOf("/"); slash > 0; slash = path.lastIndexOf("/", slash - 1)) bare.delete(path.slice(0, slash));
  };
  const start = () => {
    if (header.every((byte) => byte === 0)) { ended = true; return; }
    const sum = header.reduce((total, byte, at) => total + (at >= 148 && at < 156 ? 0x20 : byte), 0);
    if (sum !== octal(header, 148, 8)) throw broken();
    const type = String.fromCharCode(header[156] || 0x30);
    const extended = type === "x" || type === "g" || type === "L" || type === "K";
    // GNU archives use the bytes of ustar's prefix field for other things.
    const posix = decoder.decode(header.subarray(257, 263)) === "ustar\0";
    const folder = posix ? decoder.decode(field(header, 345, 155)) : "";
    const size = !extended && next.size !== undefined ? next.size : octal(header, 124, 12);
    if (!Number.isSafeInteger(size) || size < 0 || (extended && size > MAX_NAME_BYTES)) throw broken();
    const name = (!extended && next.path) || `${folder ? `${folder}/` : ""}${decoder.decode(field(header, 0, 100))}`;
    // Only whether its owner may run it. The other rights are those of whoever packed it.
    const runs = Boolean(octal(header, 100, 8) & 0o100);
    entry = { name, type, size, runs };
    if (!extended) next = {};
    left = type === "2" || type === "1" || type === "5" ? 0 : size;
    padding = (BLOCK - (left % BLOCK)) % BLOCK;
    content = extended ? new Uint8Array(size) : null;
    if (!extended && (type === "0" || type === "7")) {
      const path = name.startsWith(prefix) ? name.slice(prefix.length) : "";
      if (!isSafeRepoPath(path) || !isUnderSubpath(path, subpath)) entry = undefined;
      else if (size <= limits.heldFile && heldBytes + size <= limits.held && ANALYSED.has(classifyPath(path, runs).category)) content = new Uint8Array(size);
    }
    if (left === 0) finish();
  };
  const finish = () => {
    const bytes = content;
    content = null;
    if (!entry) return;
    const { name, type, size, runs } = entry;
    entry = undefined;
    if (type === "x") { next = { ...next, ...paxRecords(bytes!, decoder) }; return; }
    if (type === "L") { next = { ...next, path: decoder.decode(field(bytes!, 0, bytes!.length)) }; return; }
    if (type === "g" || type === "K") return;
    const path = name.startsWith(prefix) ? name.slice(prefix.length).replace(/\/+$/, "") : "";
    if (!isSafeRepoPath(path) || !isUnderSubpath(path, subpath)) return;
    if (type === "5") { add(path); return; }
    // Links are listed, never followed.
    if (type === "2" || type === "1") { add(path, { path, size: 0, link: true }); return; }
    if (type !== "0" && type !== "7") return;
    add(path, { path, size, ...(runs ? { runs: true } : {}) });
    if (!bytes || bytes.subarray(0, BINARY_WITHIN).includes(0)) return;
    heldBytes += bytes.length;
    held.set(path, bytes);
  };

  let unpacked = 0;
  try {
    for await (const chunk of gunzip(parts(response, { ...options, limit: limits.download }))) {
      unpacked += chunk.length;
      if (unpacked > limits.unpacked) throw tooLarge();
      for (let at = 0; at < chunk.length && !ended;) {
        const rest = chunk.length - at;
        if (left > 0) {
          const taken = Math.min(left, rest);
          if (content) (content as Uint8Array).set(chunk.subarray(at, at + taken), (content as Uint8Array).length - left);
          left -= taken;
          at += taken;
          if (left === 0) finish();
        } else if (padding > 0) {
          const taken = Math.min(padding, rest);
          padding -= taken;
          at += taken;
        } else {
          const taken = Math.min(BLOCK - filled, rest);
          header.set(chunk.subarray(at, at + taken), filled);
          filled += taken;
          at += taken;
          if (filled === BLOCK) { filled = 0; start(); }
        }
      }
    }
  } catch (error) {
    options.signal?.throwIfAborted();
    throw error instanceof RepoSourceError ? error : broken();
  }
  if (left > 0 || filled > 0) throw broken();
  for (const path of bare) files.set(path, { path, size: 0, link: true });
  return { files: [...files.values()].sort((a, b) => compareText(a.path, b.path)), held };
}
