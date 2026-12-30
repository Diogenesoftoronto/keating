/**
 * A repository as one nested picture: the whole, its parts, their parts, down
 * to single files. Every level shows a handful of boxes and the dependencies
 * between them, added up from the file graph, so each arrow can be traced to
 * the lines that make it true.
 */
import { baseName, directoryOf, isHelperPath } from "./classify.js";
import { compareText } from "./hash.js";
import { aboutOf } from "./readme.js";
import type { CodebaseIndex, EntryPoint, FileEdge, IndexedFile } from "./types.js";

export type AtlasKind = "repository" | "package" | "folder" | "group" | "file";

export interface AtlasNode {
  /** Folder or file path; "" for the whole repository. Groups end in `<shared start>*`, `~rest` or `~around`. */
  id: string;
  kind: AtlasKind;
  /** What the box is called: its path, less the folder the level above stands for. */
  name: string;
  /** The folder or file it stands for. A group stands for part of this folder. */
  path: string;
  /** What it is for. Markdown with code spans only; "" when nothing in the repository says. */
  purpose: string;
  parent: string | null;
  /** Ids of the boxes inside, code first. Empty for a file. */
  children: string[];
  /** Code belongs in the drawing. Tests, documents and settings stand around it. */
  role: "code" | "around";
  /** Positions in `CodebaseIndex.files`, ascending. */
  files: number[];
  lines: number;
  /** Share of the repository's file rank, in parts per million. */
  rank: number;
}

export interface Atlas {
  readonly index: CodebaseIndex;
  /** Every box by id. */
  readonly nodes: ReadonlyMap<string, AtlasNode>;
  /** For each file, by position: the boxes it sits in, from "" down to its own. */
  readonly chains: ReadonlyArray<readonly string[]>;
  /** The box for a path: its own, the one it was folded into, or the closest one around it. */
  locate(path: string): AtlasNode;
}

/** One place where a file takes something from another. */
export interface AtlasProof {
  from: string;
  /** Line in `from`. */
  line: number;
  to: string;
  names: readonly string[];
  /** No import statement: the line refers to the other file directly. */
  reference?: true;
}

export interface AtlasLink {
  /** Ids of the box that depends and the box it depends on. */
  from: string;
  to: string;
  /** Places in the code behind this link. */
  count: number;
  /** What is taken, most often taken first; at most six names. */
  names: string[];
  /** The places, those in the most central files first; at most forty. */
  proofs: AtlasProof[];
}

/** A box elsewhere in the repository that this level is tied to. */
export interface AtlasNeighbour {
  node: AtlasNode;
  links: AtlasLink[];
  count: number;
}

export interface AtlasLibrary {
  name: string;
  /** Files on this level that import it. */
  files: number;
  /** Ids of the boxes that import it, most files first. */
  boxes: string[];
}

export interface AtlasDoor {
  entry: EntryPoint;
  path: string;
  /** Its file, by as much of the path as tells it from the others of its name: a crate can have a program and a library that are called the same. Absent when no other has the name. */
  file?: string;
  /** Id of the box the program is entered through. */
  box: string;
}

/** One level of the atlas, ready to be drawn. */
export interface AtlasPlate {
  node: AtlasNode;
  /** The boxes this one sits in, from the repository down. */
  trail: AtlasNode[];
  /** Rows of boxes. Each uses what is below it, apart from the links listed in `upward`. */
  rows: AtlasNode[][];
  /** The less important parts of a crowded folder, in one box. It is tied to so much that arrows to it would say nothing. */
  rest: AtlasNode | null;
  /** Tests, documents and settings beside the code. */
  around: AtlasNode[];
  /** Links between the boxes in `rows`, most used first. */
  links: AtlasLink[];
  /** Keys (`linkKey`) of links that a path through other boxes already implies. */
  implied: ReadonlySet<string>;
  /** Keys of links that run against the rows: the two boxes depend on each other, directly or in a circle. */
  upward: ReadonlySet<string>;
  /** Links from and to the boxes in `rest` and `around`. */
  asides: AtlasLink[];
  /** Elsewhere in the repository: what uses this part, and what it uses. */
  usedBy: AtlasNeighbour[];
  uses: AtlasNeighbour[];
  /** Packages from outside the repository, most used first. */
  libraries: AtlasLibrary[];
  doors: AtlasDoor[];
}

/** More boxes than this and a picture turns into a list, so the least important ones share a box. */
const MOST_BOXES = 12;
/** Fewer files than this with the same first name are not a family. */
const LEAST_FAMILY = 3;
/** Past this many boxes, rows and arrows say nothing any more: they are listed by name instead. */
const MOST_ARRANGED = 30;
/** Settings and documents beside the code: up to this many are shown one by one. */
const MOST_AROUND = 3;
/** A folder with at least this share of source lines is code, even if most of it is tests. */
const CODE_SHARE = 0.25;
const MOST_NAMES = 6;
const MOST_PROOFS = 40;
const MOST_LIBRARIES = 12;
const MOST_DOORS = 6;
/** Settling the order within each row more often than this changes little. */
const SWEEPS = 8;

export const linkKey = (link: { from: string; to: string }): string => `${link.from}\n${link.to}`;

interface Folder {
  path: string;
  folders: Folder[];
  files: number[];
  /** Everything below, by position in `CodebaseIndex.files`. */
  all: number[];
  lines: number;
  sourceLines: number;
  rank: number;
}

function readFolders(files: readonly IndexedFile[]): Folder {
  const make = (path: string): Folder => ({ path, folders: [], files: [], all: [], lines: 0, sourceLines: 0, rank: 0 });
  const root = make("");
  const byPath = new Map([["", root]]);
  const folderAt = (path: string): Folder => {
    let folder = byPath.get(path);
    if (!folder) {
      byPath.set(path, folder = make(path));
      folderAt(directoryOf(path)).folders.push(folder);
    }
    return folder;
  };
  files.forEach((file, position) => {
    const own = directoryOf(file.path);
    folderAt(own).files.push(position);
    for (let path = own; ; path = directoryOf(path)) {
      const folder = folderAt(path);
      folder.all.push(position);
      folder.lines += file.lines;
      folder.rank += file.rank;
      if (file.category === "source") folder.sourceLines += file.lines;
      if (!path) break;
    }
  });
  return root;
}

const span = (text: string) => `\`${text}\``;

function listed(names: readonly string[], more: number): string {
  const shown = names.map(span);
  if (more > 0) return `${shown.join(", ")} and ${more.toLocaleString("en")} more`;
  return shown.length > 1 ? `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}` : shown.join("");
}

function fileSays(file: IndexedFile): string {
  if (file.summary) return file.summary;
  if (file.category === "docs") return file.symbols.find((symbol) => symbol.kind === "heading")?.name ?? "";
  const offered = file.symbols.filter((symbol) => symbol.exported && !symbol.parent && symbol.kind !== "heading").sort((a, b) => (b.uses ?? 0) - (a.uses ?? 0) || a.line - b.line);
  const names = [...new Set(offered.map((symbol) => symbol.name))];
  return names.length ? `Defines ${listed(names.slice(0, 2), names.length - 2)}.` : "";
}

/** `live-` for `live-models.ts`, `Chat` for `ChatPanel.tsx`, "" for a name of one part. */
function firstName(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1).replace(/\.[^.]*$/, "");
  return /^(?:\p{Lu}+(?=\p{Lu}\p{Ll})|\p{Lu}?[\p{Ll}\d]+|\p{Lu}+)(?:[-_.]|(?=\p{Lu}))/u.exec(name)?.[0] ?? "";
}

export function buildAtlas(index: CodebaseIndex): Atlas {
  const { files } = index;
  const nodes = new Map<string, AtlasNode>();
  /** Folders that have no box of their own, and the box that stands for them. */
  const folded = new Map<string, string>();
  const manifests = new Map(index.packages.map((manifest) => [directoryOf(manifest.path), manifest]));
  const purposes = new Map(index.modules.map((module) => [module.path === "." ? "" : module.path, module.purpose]));
  const entered = new Set(index.entryPoints.map((entry) => entry.file));
  /** A folder with a dot before its name holds settings for a tool, even where these are scripts. */
  const isCode = (folder: Folder) => folder.sourceLines > 0 && folder.sourceLines >= folder.lines * CODE_SHARE && !baseName(folder.path).startsWith(".");
  /** A folder that holds nothing but one other folder says nothing of its own. */
  const unwrap = (folder: Folder, into: string[]): Folder => {
    let inside = folder;
    while (!inside.files.length && inside.folders.length === 1 && !manifests.has(inside.path)) {
      into.push(inside.path);
      inside = inside.folders[0]!;
    }
    return inside;
  };

  /** Files that share a first name, which is how a crowded folder is usually kept in order. */
  function familiesIn(items: ReadonlyArray<Folder | number>): Map<string, number[]> {
    const families = new Map<string, number[]>();
    for (const item of items) {
      const start = typeof item === "number" ? firstName(files[item]!.path) : "";
      if (start && typeof item === "number") families.set(start, [...families.get(start) ?? [], item]);
    }
    for (const [start, members] of families) if (members.length < LEAST_FAMILY || members.length === items.length) families.delete(start);
    return families;
  }

  /** Adds the boxes inside `folder` under `parent`. Folders that would be a level with one box on it are folded into it. */
  function fill(parent: AtlasNode, folder: Folder) {
    const absorbed: string[] = [];
    let inside = folder;
    const code: Array<Folder | number> = [];
    const around: Array<Folder | number> = [];
    for (;;) {
      inside = unwrap(inside, absorbed);
      absorbed.push(inside.path);
      const folders = inside.folders.filter(isCode);
      const sources = inside.files.filter((position) => files[position]!.category === "source");
      around.push(...inside.folders.filter((child) => !isCode(child)), ...inside.files.filter((position) => files[position]!.category !== "source"));
      const [only] = folders;
      // One code folder and settings beside it is a level with one box on it, so its boxes move up.
      if (folders.length === 1 && !sources.length && !manifests.has(only!.path)) { inside = only!; continue; }
      code.push(...folders, ...sources);
      break;
    }
    for (const path of absorbed) if (path !== parent.id) folded.set(path, parent.id);
    if (!parent.purpose) parent.purpose = absorbed.map((path) => purposes.get(path)).find(Boolean) ?? "";
    const base = inside.path;
    // Inside a folder of tests or documents they are the subject.
    const main = code.length ? code : around;
    const beside = code.length ? around : [];

    const total = { rank: Math.max(1, parent.rank), lines: Math.max(1, parent.lines) };
    const score = (item: Folder | number): number => typeof item === "number"
      ? files[item]!.rank / total.rank + files[item]!.lines / total.lines + (entered.has(item) ? 0.2 : 0)
      : item.rank / total.rank + item.lines / total.lines + (item.all.some((position) => entered.has(position)) ? 0.2 : 0);
    const pathOf = (item: Folder | number) => typeof item === "number" ? files[item]!.path : item.path;
    const ranked = (items: Array<Folder | number>) => items.map((item) => ({ item, score: score(item) })).sort((a, b) => b.score - a.score || compareText(pathOf(a.item), pathOf(b.item))).map(({ item }) => item);

    const ordered = ranked(main);
    if (ordered.length <= MOST_BOXES + 1) for (const item of ordered) box(item, parent, base);
    else {
      const families = familiesIn(ordered);
      const inFamily = new Set([...families.values()].flat());
      const entries = [
        ...[...families].map(([start, items]) => ({ start, items: items as Array<Folder | number>, score: items.reduce((sum, item) => sum + score(item), 0) })),
        ...ordered.filter((item) => typeof item !== "number" || !inFamily.has(item)).map((item) => ({ start: "", items: [item], score: score(item) })),
      ].sort((a, b) => b.score - a.score || compareText(pathOf(a.items[0]!), pathOf(b.items[0]!)));
      const kept = entries.length <= MOST_BOXES + 1 ? entries : entries.slice(0, MOST_BOXES);
      for (const { start, items } of kept) {
        if (start) group(parent, base, items, `${start}*`, `${start}*`, parent.role);
        else box(items[0]!, parent, base);
      }
      const rest = entries.slice(kept.length).flatMap((entry) => entry.items);
      if (rest.length) group(parent, base, rest, "~rest", rest.every((item) => typeof item === "number") ? `${rest.length} more files` : `${rest.length} smaller parts`, parent.role);
    }

    const folders = ranked(beside.filter((item) => typeof item !== "number"));
    const loose = ranked(beside.filter((item) => typeof item === "number"));
    for (const item of folders) box(item, parent, base);
    if (loose.length <= MOST_AROUND) for (const item of loose) box(item, parent, base);
    else group(parent, base, loose, "~around", `${loose.length} other files`, "around");
  }

  /** A path less the folder its level stands for. Settings beside a lone code folder sit outside `base`, which is that folder. */
  function nameIn(path: string, base: string, parent: AtlasNode): string {
    for (const folder of [base, parent.path]) if (folder && path.startsWith(`${folder}/`)) return path.slice(folder.length + 1);
    return path;
  }

  function group(parent: AtlasNode, base: string, items: Array<Folder | number>, suffix: string, name: string, role: AtlasNode["role"]) {
    const all = items.flatMap((item) => typeof item === "number" ? [item] : item.all).sort((a, b) => a - b);
    const names = items.slice(0, 3).map((item) => nameIn(typeof item === "number" ? files[item]!.path : item.path, base, parent));
    const node: AtlasNode = {
      id: parent.id ? `${parent.id}/${suffix}` : suffix, kind: "group", name, path: base, purpose: `${listed(names, items.length - names.length)}.`, parent: parent.id, children: [], role, files: all,
      lines: all.reduce((sum, position) => sum + files[position]!.lines, 0), rank: all.reduce((sum, position) => sum + files[position]!.rank, 0),
    };
    nodes.set(node.id, node);
    parent.children.push(node.id);
    for (const item of items) box(item, node, base);
  }

  function box(item: Folder | number, parent: AtlasNode, base: string) {
    const add = (position: number, folders: readonly string[] = []) => {
      const file = files[position]!;
      for (const path of folders) folded.set(path, file.path);
      nodes.set(file.path, {
        id: file.path, kind: "file", name: nameIn(file.path, base, parent), path: file.path, purpose: fileSays(file) || folders.map((path) => purposes.get(path)).find(Boolean) || "", parent: parent.id, children: [],
        role: file.category === "source" ? "code" : "around", files: [position], lines: file.lines, rank: file.rank,
      });
      parent.children.push(file.path);
    };
    if (typeof item === "number") return add(item);
    const wrappers: string[] = [];
    const inside = unwrap(item, wrappers);
    const manifest = manifests.get(inside.path);
    // A folder around a single file is a level with one box on it, so the file stands for both.
    if (inside.all.length === 1 && !manifest) return add(inside.all[0]!, [inside.path, ...wrappers.reverse()]);
    for (const path of wrappers) folded.set(path, inside.path);
    const node: AtlasNode = {
      id: inside.path, kind: manifest ? "package" : "folder", name: nameIn(inside.path, base, parent), path: inside.path, parent: parent.id, children: [],
      purpose: [inside.path, ...wrappers.reverse()].map((path) => purposes.get(path)).find(Boolean) ?? manifest?.description ?? "",
      role: isCode(inside) ? "code" : "around", files: [...inside.all].sort((a, b) => a - b), lines: inside.lines, rank: inside.rank,
    };
    nodes.set(node.id, node);
    parent.children.push(node.id);
    fill(node, inside);
    if (!node.purpose) {
      const inner = node.children.map((id) => nodes.get(id)!).filter((child) => child.kind !== "group");
      if (inner.length) node.purpose = `Holds ${listed(inner.slice(0, 2).map((child) => child.name), node.children.length - Math.min(2, inner.length))}.`;
    }
  }

  const tree = readFolders(files);
  const root: AtlasNode = {
    id: "", kind: "repository", name: index.repo.subpath ? index.repo.subpath : index.repo.name, path: "", purpose: aboutOf(index), parent: null, children: [], role: "code",
    files: files.map((_, position) => position), lines: tree.lines, rank: tree.rank,
  };
  nodes.set("", root);
  fill(root, tree);

  const chains = files.map((file) => {
    const chain: string[] = [];
    for (let node = nodes.get(file.path); node; node = node.parent === null ? undefined : nodes.get(node.parent)) chain.unshift(node.id);
    return chain;
  });
  return {
    index, nodes, chains,
    locate(path) {
      for (let at = path.replace(/^\/+|\/+$/g, ""); at && at !== "."; at = directoryOf(at)) {
        const own = nodes.get(at) ?? nodes.get(folded.get(at) ?? "\n");
        if (own) return own;
      }
      return root;
    },
  };
}

/** Adds up what one box takes from another. */
class Tally {
  private readonly links = new Map<string, { from: string; to: string; count: number; names: Map<string, number>; proofs: Array<AtlasProof & { rank: number }> }>();
  constructor(private readonly files: readonly IndexedFile[]) {}
  add(from: string, to: string, user: number, edge: FileEdge) {
    const key = `${from}\n${to}`;
    let link = this.links.get(key);
    if (!link) this.links.set(key, link = { from, to, count: 0, names: new Map(), proofs: [] });
    link.count += 1;
    for (const name of edge.names ?? []) link.names.set(name, (link.names.get(name) ?? 0) + 1);
    const [source, target] = [this.files[user]!, this.files[edge.to]!];
    link.proofs.push({ from: source.path, line: edge.line, to: target.path, names: edge.names ?? [], ...(edge.reference ? { reference: true as const } : {}), rank: source.rank + target.rank });
  }
  finish(): AtlasLink[] {
    return [...this.links.values()].map(({ from, to, count, names, proofs }) => ({
      from, to, count,
      names: [...names].sort((a, b) => b[1] - a[1] || compareText(a[0], b[0])).slice(0, MOST_NAMES).map(([name]) => name),
      proofs: proofs.sort((a, b) => b.rank - a.rank || compareText(a.from, b.from) || a.line - b.line).slice(0, MOST_PROOFS).map(({ rank: _rank, ...proof }) => proof),
    })).sort((a, b) => b.count - a.count || compareText(linkKey(a), linkKey(b)));
  }
}

const incoming = new WeakMap<Atlas, Array<Array<{ user: number; edge: FileEdge }>>>();
/** Who depends on each file, by position. Worked out once for an atlas. */
function usersOf(atlas: Atlas) {
  let users = incoming.get(atlas);
  if (!users) {
    const found: Array<Array<{ user: number; edge: FileEdge }>> = atlas.index.files.map(() => []);
    atlas.index.files.forEach((file, user) => { for (const edge of file.imports) found[edge.to]?.push({ user, edge }); });
    incoming.set(atlas, users = found);
  }
  return users;
}

/** The boxes inside `id`, how they depend on each other, and what ties them to the rest. */
export function atlasPlate(atlas: Atlas, id: string): AtlasPlate {
  const { index, nodes, chains } = atlas;
  const node = nodes.get(id) ?? nodes.get("")!;
  const trail: AtlasNode[] = [];
  for (let up = node.parent; up !== null; up = nodes.get(up)!.parent) trail.unshift(nodes.get(up)!);
  const depth = trail.length;
  const inside = new Set(node.files);
  const boxOf = (file: number) => chains[file]![depth + 1] ?? node.id;
  /** The box a file elsewhere belongs to: where its path leaves the one that leads here. */
  const outsideOf = (file: number) => {
    const chain = chains[file]!;
    let at = 0;
    while (at < depth && chain[at + 1] === (trail[at + 1] ?? node).id) at += 1;
    return chain[at + 1]!;
  };

  const between = new Tally(index.files);
  const outward = new Tally(index.files);
  const inward = new Tally(index.files);
  const users = usersOf(atlas);
  const libraries = new Map<string, Map<string, number>>();
  for (const file of node.files) {
    const own = boxOf(file);
    for (const edge of index.files[file]!.imports) {
      if (!inside.has(edge.to)) outward.add(own, outsideOf(edge.to), file, edge);
      else if (boxOf(edge.to) !== own) between.add(own, boxOf(edge.to), file, edge);
    }
    for (const { user, edge } of users[file]!) if (!inside.has(user)) inward.add(outsideOf(user), own, user, edge);
    for (const name of index.files[file]!.external ?? []) {
      const by = libraries.get(name) ?? new Map<string, number>();
      by.set(own, (by.get(own) ?? 0) + 1);
      libraries.set(name, by);
    }
  }

  const children = node.children.map((child) => nodes.get(child)!);
  const code = children.filter((child) => child.role === "code");
  const subject = code.length ? code : children;
  const rest = subject.find((child) => child.id.endsWith("~rest")) ?? null;
  const main = subject.filter((child) => child !== rest);
  const around = code.length ? children.filter((child) => child.role !== "code") : [];
  const drawn = new Set(main.map((child) => child.id));
  const all = between.finish();
  const links = all.filter((link) => drawn.has(link.from) && drawn.has(link.to));
  const { rows, upward, implied } = main.length > MOST_ARRANGED
    ? { rows: [main.map((child) => child.id).sort(compareText)], upward: new Set<string>(), implied: new Set(links.map(linkKey)) }
    : arrange(main.map((child) => child.id), links);

  const neighbours = (found: AtlasLink[], end: "from" | "to"): AtlasNeighbour[] => {
    const grouped = new Map<string, AtlasLink[]>();
    for (const link of found) grouped.set(link[end], [...grouped.get(link[end]) ?? [], link]);
    return [...grouped].map(([other, own]) => ({ node: nodes.get(other)!, links: own, count: own.reduce((sum, link) => sum + link.count, 0) }))
      .sort((a, b) => Number(a.node.role !== "code") - Number(b.node.role !== "code") || b.count - a.count || compareText(a.node.id, b.node.id));
  };
  const within = index.entryPoints.filter((entry) => inside.has(entry.file));
  // A script kept beside the program leads into its own folder, and not into the whole.
  const foremost = within.filter((entry) => !isHelperPath(index.files[entry.file]!.path));
  const entries = (foremost.length ? foremost : within).slice(0, MOST_DOORS).map((entry) => ({ entry, path: index.files[entry.file]!.path }));
  const doors = entries.map(({ entry, path }): AtlasDoor => {
    const namesakes = entries.filter((other) => other.entry.name === entry.name && other.path !== path);
    const file = namesakes.some((other) => baseName(other.path) === baseName(path)) ? path : baseName(path);
    return { entry, path, ...(namesakes.length ? { file } : {}), box: boxOf(entry.file) };
  });
  return {
    node, trail, rest, around, links, upward, implied,
    rows: rows.map((row) => row.map((child) => nodes.get(child)!)),
    asides: all.filter((link) => !drawn.has(link.from) || !drawn.has(link.to)),
    usedBy: neighbours(inward.finish(), "from"),
    uses: neighbours(outward.finish(), "to"),
    libraries: [...libraries].map(([name, by]) => ({
      name, files: [...by.values()].reduce((sum, count) => sum + count, 0), boxes: [...by].sort((a, b) => b[1] - a[1] || compareText(a[0], b[0])).map(([box]) => box),
    })).sort((a, b) => b.files - a.files || compareText(a.name, b.name)).slice(0, MOST_LIBRARIES),
    doors,
  };
}

/**
 * Puts boxes in rows so that nearly every link points down. Circles are cut
 * where the fewest links have to point up, and within a row each box sits near
 * the ones it is tied to.
 */
export function arrange(ids: readonly string[], links: readonly AtlasLink[]): { rows: string[][]; upward: Set<string>; implied: Set<string> } {
  const place = new Map(cutCircles(ids, links).map((id, position) => [id, position]));
  const upward = new Set(links.filter((link) => place.get(link.from)! > place.get(link.to)!).map(linkKey));
  const down = new Map<string, string[]>(ids.map((id) => [id, []]));
  for (const link of links) if (!upward.has(linkKey(link))) down.get(link.from)!.push(link.to);

  const level = new Map<string, number>();
  /** Everything each box leads to in two steps or more. */
  const beyond = new Map<string, Set<string>>();
  for (const id of [...ids].sort((a, b) => place.get(b)! - place.get(a)!)) {
    const next = down.get(id)!;
    level.set(id, next.length ? 1 + Math.max(...next.map((to) => level.get(to)!)) : 0);
    beyond.set(id, new Set(next.flatMap((to) => [...down.get(to)!, ...beyond.get(to)!])));
  }
  const implied = new Set(links.filter((link) => !upward.has(linkKey(link)) && beyond.get(link.from)!.has(link.to)).map(linkKey));

  const tied = new Map<string, string[]>(ids.map((id) => [id, []]));
  for (const link of links) { tied.get(link.from)!.push(link.to); tied.get(link.to)!.push(link.from); }
  const alone = ids.filter((id) => !tied.get(id)!.length);
  const rows: string[][] = [];
  for (const id of ids) if (tied.get(id)!.length) (rows[level.get(id)!] ??= []).push(id);
  const ordered = rows.filter(Boolean).reverse();
  const across = new Map<string, number>();
  const settle = (row: readonly string[]) => row.forEach((id, position) => across.set(id, (position + 0.5) / row.length));
  ordered.forEach(settle);
  for (let sweep = 0; sweep < SWEEPS; sweep += 1) {
    for (const row of sweep % 2 ? [...ordered].reverse() : ordered) {
      const pull = new Map(row.map((id) => [id, tied.get(id)!.reduce((sum, other) => sum + across.get(other)!, 0) / tied.get(id)!.length]));
      row.sort((a, b) => pull.get(a)! - pull.get(b)! || compareText(a, b));
      settle(row);
    }
  }
  if (alone.length) ordered.push(alone);
  return { rows: ordered, upward, implied };
}

/** An order of boxes in which few links point back: whatever nothing uses comes first, whatever uses nothing comes last. */
function cutCircles(ids: readonly string[], links: readonly AtlasLink[]): string[] {
  const left = new Set(ids);
  const first: string[] = [];
  const last: string[] = [];
  const weigh = (id: string) => {
    let [out, back] = [0, 0];
    for (const link of links) {
      if (link.from === id && left.has(link.to)) out += link.count;
      if (link.to === id && left.has(link.from)) back += link.count;
    }
    return { out, back };
  };
  while (left.size) {
    const now = [...left].map((id) => ({ id, ...weigh(id) }));
    const sinks = now.filter((entry) => entry.out === 0);
    const sources = now.filter((entry) => entry.out > 0 && entry.back === 0);
    if (sinks.length) { last.unshift(...sinks.map((entry) => entry.id)); for (const { id } of sinks) left.delete(id); continue; }
    if (sources.length) { first.push(...sources.map((entry) => entry.id)); for (const { id } of sources) left.delete(id); continue; }
    const next = now.reduce((best, entry) => entry.out - entry.back > best.out - best.back ? entry : best);
    first.push(next.id);
    left.delete(next.id);
  }
  return [...first, ...last];
}

/** What a newcomer should notice about a level, in a sentence or three. Markdown with code spans only. */
export function plateCaption(plate: AtlasPlate): string {
  const { node, rows, links, doors } = plate;
  const boxes = rows.flat();
  if (boxes.length < 2 || boxes.length > MOST_ARRANGED) return "";
  const says: string[] = [];
  const nameOf = (id: string) => span(boxes.find((box) => box.id === id)?.name ?? id);
  const isNamed = (id: string) => boxes.find((box) => box.id === id)?.kind !== "group";

  const biggest = boxes.reduce((best, box) => box.lines > best.lines ? box : best);
  const total = boxes.reduce((sum, box) => sum + box.lines, 0);
  const most = boxes.length > 2 && biggest.kind !== "group" && biggest.lines > total * 0.6;
  // A library does not start anywhere: other programs reach for it. What is most surely where one comes in stands first.
  const [offered, others] = [doors.filter((door) => door.entry.kind === "exports"), doors.filter((door) => door.entry.kind !== "exports")];
  const starts = doors[0]?.entry.kind === "exports" ? [] : others;
  // The users of a C library name its header, and not the file that does the work.
  const headers = offered.filter((door) => door.path.endsWith(door.entry.name));
  const ways = [...new Set((starts.length ? starts : headers.length ? headers : offered).filter((door) => boxes.some((box) => box.id === door.box)).map((door) => door.box))].filter(isNamed).slice(0, 2);
  const both = most && ways.length === 1 && ways[0] === biggest.id;
  if (most && !both) says.push(`Most of the code is in ${span(biggest.name)}.`);
  if (ways.length) says.push(`${node.kind !== "repository" ? "It is entered through" : starts.length ? "The program starts in" : "Other programs use it through"} ${ways.map(nameOf).join(" and ")}${both ? ", which also holds most of the code" : ""}.`);

  const used = new Map<string, number>();
  for (const link of links) used.set(link.to, (used.get(link.to) ?? 0) + 1);
  const [base] = [...used].filter(([id]) => isNamed(id)).sort((a, b) => b[1] - a[1] || compareText(a[0], b[0]));
  if (base && base[1] >= 3) says.push(`${base[1] === boxes.length - 1 ? "Everything here leans" : `${base[1]} of the other parts lean`} on ${nameOf(base[0])}.`);
  if (!links.length) says.push("These parts do not use each other.");
  return says.join(" ");
}
