/** Writes `.tar.gz` files the way the forges do, and the ways a hostile server might. */
import { gzipSync } from "node:zlib";

export interface TarEntry {
  name: string;
  body?: string | Uint8Array;
  /** "0" a file, "1" and "2" links, "5" a directory, "x" and "g" pax records, "L" a long name. */
  type?: string;
  /** ustar's second field for the front of a long path. */
  folder?: string;
  /** What the header claims, when that is not the length of the body. */
  size?: number;
  /** Whether it may be run. */
  runs?: boolean;
}

/** One pax record: its own length, a key and a value. */
export function pax(key: string, value: string): string {
  const rest = ` ${key}=${value}\n`;
  const bytes = Buffer.byteLength(rest);
  let length = bytes + String(bytes).length;
  if (String(length).length > String(bytes).length) length += 1;
  return `${length}${rest}`;
}

function header({ name, type = "0", folder = "", runs = false }: TarEntry, size: number, magic: string): Buffer {
  const block = Buffer.alloc(512);
  block.write(name, 0, 100);
  block.write(runs ? "0000755\0" : "0000644\0", 100);
  block.write("0000000\0", 108);
  block.write("0000000\0", 116);
  block.write(`${size.toString(8).padStart(11, "0")}\0`, 124);
  block.write("14371573743\0", 136);
  block.write("        ", 148);
  block.write(type, 156);
  block.write(magic, 257, "latin1");
  block.write(folder, 345, 155);
  block.write(`${block.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, "0")}\0 `, 148);
  return block;
}

/** `git` is what `git archive` writes and Radicle's seeds send; `gnu` is what Tangled's knots send. */
export function tar(entries: readonly TarEntry[], format: "git" | "gnu" = "git"): Buffer {
  const magic = format === "git" ? "ustar\0" + "00" : "ustar  \0";
  const blocks = entries.flatMap((entry) => {
    const body = Buffer.from(entry.body ?? "");
    return [header(entry, entry.size ?? body.length, magic), body, Buffer.alloc((512 - (body.length % 512)) % 512)];
  });
  return Buffer.concat([...blocks, Buffer.alloc(1024)]);
}

export function tarGz(entries: readonly TarEntry[], format?: "git" | "gnu"): Buffer {
  return gzipSync(tar(entries, format));
}
