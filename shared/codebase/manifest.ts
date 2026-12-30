/** What package manifests declare: names, descriptions, entry files, and where other packages find them. */
import { clip, plainWords } from "./analyse/source-text.js";
import { baseName, directoryOf } from "./classify.js";
import type { EntryPointKind, PackageManifest } from "./types.js";

/** A file a manifest names, relative to the manifest's directory. */
export interface DeclaredEntry {
  kind: EntryPointKind;
  /** The command, package or script name. */
  name: string;
  target: string;
  /** For `module:function` targets, the function. */
  symbol?: string;
}

export interface Manifest extends PackageManifest {
  /** Directory of the manifest; "" for the repository root. */
  dir: string;
  /** package.json only: an app or workspace that is never published for others to import. */
  isPrivate?: true;
  entries: DeclaredEntry[];
  /** package.json only: the `exports` and `imports` fields as written. */
  exports?: unknown;
  imports?: unknown;
  /** Cargo.toml only: the crates it depends on, as code spells them. */
  crates?: string[];
}

type Table = Record<string, unknown>;

function isTable(value: unknown): value is Table {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asText(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** JSON with comments and trailing commas, as compiler settings are written; null when it is malformed. */
export function parseLooseJson(text: string): unknown {
  const bare = text.replace(/^\uFEFF/, "").replace(/"(?:[^"\\\n]|\\.)*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (part) => part.startsWith('"') ? part : " ")
    .replace(/"(?:[^"\\\n]|\\.)*"|,(?=\s*[}\]])/g, (part) => part.startsWith('"') ? part : "");
  try { return JSON.parse(bare); } catch { return null; }
}

/** The part of TOML that manifests use: tables, arrays of tables, strings, arrays and inline tables. */
export function parseToml(text: string): Table {
  const root: Table = Object.create(null);
  let table = root;
  let at = 0;
  const blank = (lines: boolean) => {
    for (;;) {
      const skipped = (lines ? /(?:\s+|#[^\n]*)*/y : /[ \t]*/y);
      skipped.lastIndex = at;
      const end = skipped.exec(text)![0].length;
      if (!end) return;
      at += end;
    }
  };
  const key = (): string[] => {
    const parts: string[] = [];
    for (;;) {
      blank(false);
      const part = /"((?:[^"\\\n]|\\.)*)"|'([^'\n]*)'|([\w-]+)/y;
      part.lastIndex = at;
      const match = part.exec(text);
      if (!match) return parts;
      at = part.lastIndex;
      parts.push(match[1] ?? match[2] ?? match[3]!);
      blank(false);
      if (text[at] !== ".") return parts;
      at += 1;
    }
  };
  const within = (from: Table, path: readonly string[]): Table => {
    let here = from;
    for (const part of path) {
      const next = here[part];
      const inner = Array.isArray(next) ? next.at(-1) : next;
      here = isTable(inner) ? inner : (here[part] = Object.create(null) as Table);
    }
    return here;
  };
  const value = (depth: number): unknown => {
    blank(true);
    const long = text.startsWith('"""', at) ? '"""' : text.startsWith("'''", at) ? "'''" : null;
    if (long) {
      const end = text.indexOf(long, at + 3);
      const out = text.slice(at + 3, end < 0 ? text.length : end);
      at = end < 0 ? text.length : end + 3;
      return out.replace(/^\n/, "");
    }
    const quoted = /"((?:[^"\\\n]|\\.)*)"|'([^'\n]*)'/y;
    quoted.lastIndex = at;
    const match = quoted.exec(text);
    if (match) { at = quoted.lastIndex; return match[2] ?? match[1]!.replace(/\\(["\\])/g, "$1").replace(/\\[nrt]/g, " "); }
    if (text[at] === "[" && depth < 8) {
      const items: unknown[] = [];
      at += 1;
      for (blank(true); at < text.length && text[at] !== "]"; blank(true)) {
        const before = at;
        items.push(value(depth + 1));
        blank(true);
        if (text[at] === ",") at += 1;
        if (at === before) break;
      }
      at += 1;
      return items;
    }
    if (text[at] === "{" && depth < 8) {
      const inline: Table = Object.create(null);
      at += 1;
      for (blank(true); at < text.length && text[at] !== "}"; blank(true)) {
        const path = key();
        if (!path.length || text[at] !== "=") break;
        at += 1;
        within(inline, path.slice(0, -1))[path.at(-1)!] = value(depth + 1);
        blank(true);
        if (text[at] === ",") at += 1;
      }
      at += 1;
      return inline;
    }
    const bare = /[^\s,\]}#]*/y;
    bare.lastIndex = at;
    const word = bare.exec(text)![0];
    at += word.length;
    return word === "true" ? true : word === "false" ? false : word;
  };
  while (at < text.length) {
    blank(true);
    if (at >= text.length) break;
    const header = /(\[\[?)/y;
    header.lastIndex = at;
    const open = header.exec(text)?.[0];
    if (open) {
      at += open.length;
      const path = key();
      const parent = within(root, path.slice(0, -1));
      const last = path.at(-1) ?? "";
      if (open === "[[") {
        const list = Array.isArray(parent[last]) ? parent[last] as unknown[] : (parent[last] = [] as unknown[]) as unknown[];
        table = Object.create(null) as Table;
        list.push(table);
      } else table = within(root, path);
    } else {
      const path = key();
      if (path.length && text[at] === "=") { at += 1; within(table, path.slice(0, -1))[path.at(-1)!] = value(0); }
    }
    const newline = text.indexOf("\n", at);
    at = newline < 0 ? text.length : newline + 1;
  }
  return root;
}

function tableAt(from: unknown, ...path: string[]): Table {
  let here = from;
  for (const part of path) here = isTable(here) ? here[part] : undefined;
  return isTable(here) ? here : {};
}

function commandEntries(commands: Table, kind: EntryPointKind): DeclaredEntry[] {
  return Object.entries(commands).flatMap(([name, target]) => {
    const [module, symbol] = (asText(target) ?? asText(tableAt(target).reference) ?? "").split(":");
    return module ? [{ kind, name, target: module.trim(), ...(symbol ? { symbol: symbol.trim().split(/[.\s[]/)[0]! } : {}) }] : [];
  });
}

/** Scripts worth offering as a place to start; the rest build, test and lint. */
const RUN_SCRIPTS = /^(?:start|dev|serve|develop|server|cli|main)(?::[\w-]+)?$/;
const RUNNERS = /(?:^|&&|;|\|)\s*(?:[A-Z_][A-Z0-9_]*=\S*\s+)*(?:(?:npx|bunx|pnpm exec|yarn)\s+)?(?:node|nodemon|bun(?:\s+run)?|tsx(?:\s+watch)?|ts-node(?:-dev|-esm)?|deno\s+run|electron)\s+(?:-\S+(?:[ =]\S+)?\s+)*?(\.?[\w./-]+\.[cm]?[jt]sx?)\b/;

/** A script that starts or packs the folder as an Electron app. Then `main` is where Electron starts it, and nobody imports it. */
const RUNS_ELECTRON = /(?:^|&&|;|\|)\s*(?:[A-Z_][A-Z0-9_]*=\S*\s+)*(?:(?:npx|bunx|pnpm exec|yarn)\s+)?(?:electron\s+(?:-\S+\s+)*\.(?=\s|$)|electron-(?:builder|forge|vite)\b)/;

function readNpm(text: string): Omit<Manifest, "path" | "kind" | "dir"> | null {
  const json = parseLooseJson(text);
  if (!isTable(json)) return null;
  const name = asText(json.name);
  const short = name?.split("/").pop() ?? "main";
  const entries: DeclaredEntry[] = [];
  const bin = json.bin;
  if (typeof bin === "string") entries.push({ kind: "bin", name: short, target: bin });
  else for (const [command, target] of Object.entries(tableAt(bin))) if (typeof target === "string") entries.push({ kind: "bin", name: command, target });
  const isElectron = Object.values(tableAt(json.scripts)).some((script) => typeof script === "string" && RUNS_ELECTRON.test(script));
  for (const field of ["source", "module", "main", "types", "typings"]) {
    const target = asText(json[field]);
    if (target) entries.push({ kind: isElectron ? "main-function" : "exports", name: name ?? short, target });
  }
  for (const [script, command] of Object.entries(tableAt(json.scripts))) {
    const target = RUN_SCRIPTS.test(script) && typeof command === "string" ? RUNNERS.exec(command)?.[1] : undefined;
    if (target) entries.push({ kind: "script", name: script, target });
  }
  return { name, description: asText(json.description), entries, ...(json.private === true ? { isPrivate: true as const } : {}), ...(json.exports !== undefined ? { exports: json.exports } : {}), ...(json.imports !== undefined ? { imports: json.imports } : {}) };
}

function readCargo(text: string): Omit<Manifest, "path" | "kind" | "dir"> {
  const toml = parseToml(text);
  const own = tableAt(toml, "package");
  const name = asText(own.name);
  const bins = Array.isArray(toml.bin) ? toml.bin.filter(isTable) : [];
  const lib = asText(tableAt(toml, "lib").path);
  const crates = [toml, ...Object.values(tableAt(toml, "target"))].flatMap((from) => ["dependencies", "dev-dependencies", "build-dependencies"].flatMap((list) => Object.keys(tableAt(from, list))));
  return {
    name, description: asText(own.description), crates: crates.map((crate) => crate.replace(/-/g, "_")),
    entries: [
      ...bins.flatMap((bin): DeclaredEntry[] => { const binName = asText(bin.name) ?? name ?? "main"; return [{ kind: "bin", name: binName, target: asText(bin.path) ?? `src/bin/${binName}.rs` }]; }),
      ...(lib ? [{ kind: "exports" as const, name: name ?? "lib", target: lib }] : []),
    ],
  };
}

function readPython(path: string, text: string): Omit<Manifest, "path" | "kind" | "dir"> {
  if (/\.toml$/i.test(path)) {
    const toml = parseToml(text);
    const project = tableAt(toml, "project");
    const poetry = tableAt(toml, "tool", "poetry");
    return {
      name: asText(project.name) ?? asText(poetry.name), description: asText(project.description) ?? asText(poetry.description),
      entries: [...commandEntries(tableAt(project, "scripts"), "bin"), ...commandEntries(tableAt(project, "gui-scripts"), "bin"), ...commandEntries(tableAt(poetry, "scripts"), "bin")],
    };
  }
  const field = (name: string) => /\.py$/i.test(path)
    ? new RegExp(`\\b${name}\\s*=\\s*(["'])(.*?)\\1`).exec(text)?.[2]?.trim() || null
    : new RegExp(`^${name}\\s*=\\s*(.+)$`, "m").exec(text)?.[1]?.trim() || null;
  const commands = /console_scripts["']?\s*[:=]\s*(?:\[([\s\S]*?)\]|((?:\n[ \t]+\S.*)+))/.exec(text);
  const entries = [...(commands?.[1] ?? commands?.[2] ?? "").matchAll(/([\w.-]+)\s*=\s*([\w.]+):(\w+)/g)].map(([, name, target, symbol]): DeclaredEntry => ({ kind: "bin", name: name!, target: target!, symbol: symbol! }));
  return { name: field("name"), description: field("description"), entries };
}

const tag = (text: string, name: string) => new RegExp(`<${name}>\\s*([^<]+?)\\s*</${name}>`).exec(text)?.[1] ?? null;

/** Read one manifest; null when the file is not one, or cannot be read. */
export function readManifest(path: string, text: string): Manifest | null {
  const file = baseName(path);
  const lower = file.toLowerCase();
  const found = ((): Omit<Manifest, "path" | "dir"> | null => {
    if (lower === "package.json") { const npm = readNpm(text); return npm && { kind: "npm", ...npm }; }
    if (lower === "cargo.toml") return { kind: "cargo", ...readCargo(text) };
    if (lower === "go.mod") return { kind: "go", name: /^module\s+"?([^\s"]+)/m.exec(text)?.[1] ?? null, description: null, entries: [] };
    if (lower === "pyproject.toml" || lower === "setup.py" || lower === "setup.cfg") return { kind: "python", ...readPython(path, text) };
    if (lower === "pom.xml") {
      const own = text.replace(/<!--[\s\S]*?-->/g, "").replace(/<(parent|dependencies|dependencyManagement|build|profiles|licenses|developers)>[\s\S]*?<\/\1>/g, "");
      return { kind: "maven", name: tag(own, "artifactId"), description: tag(own, "description"), entries: [] };
    }
    if (/^(?:settings|build)\.gradle(?:\.kts)?$/.test(lower)) {
      return { kind: "gradle", name: /rootProject\.name\s*=\s*["']([^"']+)["']/.exec(text)?.[1] ?? null, description: /^\s*description\s*=?\s*["']([^"']+)["']/m.exec(text)?.[1] ?? null, entries: [] };
    }
    if (lower === "composer.json") {
      const json = parseLooseJson(text);
      if (!isTable(json)) return null;
      const bin = Array.isArray(json.bin) ? json.bin : [json.bin];
      return { kind: "composer", name: asText(json.name), description: asText(json.description), entries: bin.flatMap((target): DeclaredEntry[] => typeof target === "string" ? [{ kind: "bin", name: baseName(target), target }] : []) };
    }
    if (lower.endsWith(".gemspec")) {
      const field = (name: string) => { const value = new RegExp(`\\.${name}\\s*=\\s*(["'])(.*?)\\1`).exec(text)?.[2]?.trim(); return value && !value.includes("#{") ? value : null; };
      const name = field("name") ?? file.replace(/\.gemspec$/i, "");
      return { kind: "gem", name, description: field("summary") ?? field("description"), entries: [{ kind: "exports", name, target: `lib/${name.replace(/-/g, "/")}.rb` }, { kind: "exports", name, target: `lib/${name}.rb` }] };
    }
    if (lower === "package.swift") return { kind: "swiftpm", name: /\bname:\s*"([^"]+)"/.exec(text)?.[1] ?? null, description: null, entries: [] };
    if (/\.(?:csproj|fsproj)$/.test(lower)) return { kind: "dotnet", name: tag(text, "AssemblyName") ?? tag(text, "PackageId") ?? file.replace(/\.\w+$/, ""), description: tag(text, "Description"), entries: [] };
    return null;
  })();
  if (!found) return null;
  const tidy = (value: string | null, max: number) => { const words = value === null ? "" : plainWords(value.replace(/[\u0000-\u001f\u007f]+/g, " ")); return words ? clip(words, max) : null; };
  return { ...found, path, dir: directoryOf(path), name: tidy(found.name, 200), description: tidy(found.description, 300), entries: found.entries.map((entry) => ({ ...entry, name: entry.name.replace(/[\u0000-\u001f\u007f]+/g, "") })) };
}
