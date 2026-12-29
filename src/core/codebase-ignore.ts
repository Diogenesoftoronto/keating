/** What a `.gitignore` leaves out, for folders that git does not look after. Inside a repository git answers this itself. */

export interface IgnoreRule {
  /** A line with a `!`: it brings back what an earlier line left out. */
  keeps: boolean;
  foldersOnly: boolean;
  /** Fits paths as they are written from the folder of the `.gitignore`. */
  pattern: RegExp;
}

/** The rules of one `.gitignore`, and the folder it is in ("" for the top). */
export interface IgnoreFile {
  folder: string;
  rules: readonly IgnoreRule[];
}

const NAMED_SETS: Readonly<Record<string, string>> = { alnum: "a-zA-Z0-9", alpha: "a-zA-Z", blank: " \\t", digit: "0-9", lower: "a-z", punct: "!-\\/:-@\\[-`{-~", space: "\\s", upper: "A-Z", xdigit: "0-9a-fA-F" };
const literal = (char: string) => char.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&");

/** `[a-z]`, `[!abc]` or `[[:digit:]]`, from its first bracket, and where it ends. Null when it never closes. */
function setAt(glob: string, start: number): { set: string; end: number } | null {
  let at = start + 1;
  const isNot = glob[at] === "!" || glob[at] === "^";
  if (isNot) at += 1;
  let inside = "";
  for (let first = true; at < glob.length; first = false) {
    const char = glob[at]!;
    if (char === "]" && !first) return { set: `(?!/)[${isNot ? "^" : ""}${inside}]`, end: at + 1 };
    const named = /^\[:(\w+):\]/.exec(glob.slice(at));
    if (named) {
      inside += NAMED_SETS[named[1]!] ?? "";
      at += named[0].length;
    } else if (char === "-" && !first && glob[at + 1] !== "]") {
      inside += "-";
      at += 1;
    } else {
      if (char === "\\") at += 1;
      inside += literal(glob[at] ?? "");
      at += 1;
    }
  }
  return null;
}

/** The pattern of one line as a regular expression; null for one that fits nothing. */
function patternOf(glob: string): RegExp | null {
  // Without a slash inside it a pattern fits a name at any depth.
  let pattern = glob.includes("/") ? "^" : "^(?:.*/)?";
  for (let at = glob.startsWith("/") ? 1 : 0; at < glob.length;) {
    const char = glob[at]!;
    if (char === "*") {
      let end = at;
      while (glob[end] === "*") end += 1;
      const isAnyDepth = end - at > 1 && (at === 0 || glob[at - 1] === "/");
      if (isAnyDepth && glob[end] === "/") [pattern, at] = [`${pattern}(?:.*/)?`, end + 1];
      else [pattern, at] = [`${pattern}${isAnyDepth && end === glob.length ? ".+" : "[^/]*"}`, end];
    } else if (char === "?") [pattern, at] = [`${pattern}[^/]`, at + 1];
    else if (char === "[") {
      const found = setAt(glob, at);
      if (!found) return null;
      [pattern, at] = [pattern + found.set, found.end];
    } else {
      const isEscaped = char === "\\";
      if (isEscaped && at + 1 === glob.length) return null;
      [pattern, at] = [pattern + literal(isEscaped ? glob[at + 1]! : char), at + (isEscaped ? 2 : 1)];
    }
  }
  // Someone may have written a range backwards.
  try { return new RegExp(`${pattern}$`, "s"); } catch { return null; }
}

export function readIgnoreFile(text: string): IgnoreRule[] {
  return text.replace(/^\uFEFF/, "").split(/\r?\n/).flatMap((line) => {
    // A blank at the end counts only behind a backslash.
    let glob = line.replace(/(?<!\\) +$/, "");
    if (!glob || glob.startsWith("#")) return [];
    const keeps = glob.startsWith("!");
    if (keeps) glob = glob.slice(1);
    const foldersOnly = glob.endsWith("/");
    if (foldersOnly) glob = glob.slice(0, -1);
    const pattern = glob ? patternOf(glob) : null;
    return pattern ? [{ keeps, foldersOnly, pattern }] : [];
  });
}

/** Whether a file or folder is left out. `files` holds every `.gitignore` on the way to it, the top one first: the last line that fits decides. */
export function isIgnored(files: readonly IgnoreFile[], path: string, isFolder: boolean): boolean {
  for (let depth = files.length - 1; depth >= 0; depth -= 1) {
    const { folder, rules } = files[depth]!;
    const name = folder ? path.slice(folder.length + 1) : path;
    for (let at = rules.length - 1; at >= 0; at -= 1) {
      const { keeps, foldersOnly, pattern } = rules[at]!;
      if ((isFolder || !foldersOnly) && pattern.test(name)) return !keeps;
    }
  }
  return false;
}
