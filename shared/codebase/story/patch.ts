/**
 * Which files each commit of a series changed, read from the patches git makes
 * for mailing them, which is how GitHub hands over many commits at once. Only
 * names and counts are kept: neither the changes nor the addresses in the
 * headers go any further.
 */
import type { HistoryFile } from "../story-types.js";

const START = /^From ([0-9a-f]{40}|[0-9a-f]{64}) Mon Sep 17 00:00:00 2001$/;
const MAX_FILES = 3_000;

/** The files of every commit in the series, by its id. */
export function readPatches(text: string): Map<string, HistoryFile[]> {
  const found = new Map<string, HistoryFile[]>();
  let files: HistoryFile[] | null = null;
  let file: { path: string | null; from: string | null; additions: number; deletions: number; isNew: boolean } | null = null;
  /** Lines of the old and the new text that the current hunk still has to give. */
  let [old, next] = [0, 0];
  const close = () => {
    if (file?.path && files && files.length < MAX_FILES) files.push({ path: file.path, ...(file.from !== null && file.from !== file.path ? { previousPath: file.from } : {}), additions: file.additions, deletions: file.deletions, ...(file.isNew ? { isNew: true as const } : {}) });
    file = null;
  };
  let at = 0;
  while (at < text.length) {
    let end = text.indexOf("\n", at);
    if (end < 0) end = text.length;
    const mark = text[at];
    // Inside a hunk every line is content, whatever it looks like.
    if (file && (old > 0 || next > 0)) {
      const open: NonNullable<typeof file> = file;
      if (mark === "+") { open.additions += 1; next -= 1; } else if (mark === "-") { open.deletions += 1; old -= 1; } else if (mark !== "\\") { old -= 1; next -= 1; }
      at = end + 1;
      continue;
    }
    if (mark === "F" || mark === "d" || mark === "r" || mark === "n" || mark === "+" || mark === "-" || mark === "@") {
      const line = text.slice(at, Math.min(end, at + 4000));
      const start = mark === "F" ? START.exec(line) : null;
      if (start && text.startsWith("From: ", end + 1)) { close(); files = []; found.set(start[1]!, files); }
      else if (files && line.startsWith("diff --git ")) { close(); file = { path: sameName(line.slice(11)), from: null, additions: 0, deletions: 0, isNew: false }; }
      else if (file) {
        const open: NonNullable<typeof file> = file;
        const hunk = mark === "@" ? /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line) : null;
        if (hunk) [old, next] = [Number(hunk[1] ?? 1), Number(hunk[2] ?? 1)];
        else if (line.startsWith("new file mode ")) open.isNew = true;
        else if (line.startsWith("rename from ")) open.from = unquote(line.slice(12));
        else if (line.startsWith("rename to ")) open.path = unquote(line.slice(10));
        // The name after "+++" is the new one, and a deleted file has only the old one.
        else if (line.startsWith("+++ ") && !line.startsWith("+++ /dev/null")) open.path = unquote(line.slice(4)).slice(2);
        else if (line.startsWith("--- ") && !line.startsWith("--- /dev/null")) open.path ??= unquote(line.slice(4)).slice(2);
      }
    }
    at = end + 1;
  }
  close();
  return found;
}

/** The name in "a/x b/x", which stands there twice when the file was not renamed. */
function sameName(names: string): string | null {
  if (names.startsWith("\"")) { const [first] = /^"(?:[^"\\]|\\.)*"/.exec(names) ?? []; return first ? unquote(first).slice(2) : null; }
  const half = (names.length - 1) / 2;
  return Number.isInteger(half) && names.slice(2, half) === names.slice(half + 3) ? names.slice(2, half) : null;
}

/** Git writes a name with unusual characters in quotes, its bytes as octal numbers. */
function unquote(name: string): string {
  // Git puts a tab after a name that holds a space.
  const plain = name.replace(/\t$/, "");
  if (!/^".*"$/.test(plain)) return plain;
  const bytes: number[] = [];
  const inside = plain.slice(1, -1);
  for (let at = 0; at < inside.length; at += 1) {
    if (inside[at] !== "\\") { bytes.push(...new TextEncoder().encode(String.fromCodePoint(inside.codePointAt(at)!))); if (inside.codePointAt(at)! > 0xffff) at += 1; continue; }
    const octal = /^[0-7]{3}/.exec(inside.slice(at + 1))?.[0];
    if (octal) { bytes.push(Number.parseInt(octal, 8)); at += 3; continue; }
    at += 1;
    bytes.push(({ n: 10, t: 9, r: 13, a: 7, b: 8, f: 12, v: 11 } as Record<string, number>)[inside[at] ?? ""] ?? inside.charCodeAt(at));
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}
