/** Groups files into directory modules and says, in one line each, what they are for. */
import { describingParagraph } from "./analyse/markdown.js";
import { clip, firstSentence, plainWords } from "./analyse/source-text.js";
import { baseName, directoryOf, isExamplePath } from "./classify.js";
import { layersOf } from "./graph.js";
import { compareText } from "./hash.js";
import type { LinkFile, Links } from "./link.js";
import type { Manifest } from "./manifest.js";
import type { Resolver } from "./resolve.js";
import type { ModuleInfo, ModuleKind, PurposeSource } from "./types.js";

export interface ModuleInput {
  files: readonly LinkFile[];
  links: Links;
  ranks: readonly number[];
  manifests: readonly Manifest[];
  resolver: Resolver;
  repoName: string;
  /** Directory the index is limited to; "" for the whole repository. */
  subpath: string;
  /** Text of an analysed file. */
  read: (path: string) => string | undefined;
}

interface Cluster {
  /** Directory; "" for the repository root. */
  path: string;
  /** Set for a whole tree of tests, examples or documents. */
  tree?: ModuleKind;
  files: number[];
}

const MAX_PURPOSE = 300;

/** Directories that are kept whole, because what is inside them is one kind of thing. */
const TREES: ReadonlyArray<readonly [ModuleKind, RegExp]> = [
  ["test", /^(?:__tests__|tests?|specs?|e2e|cypress|testdata|fixtures|unittests?|[a-z]+Tests?|[a-z-]+-tests?)$/],
  ["example", /^_*(?:examples?|samples?|demos?|playgrounds?|sandbox|tutorials?|bench|benches|benchmarks?|jmh)$/i],
  ["docs", /^(?:docs?|documentation|website)$/i],
];
/** Directory names that say nothing about what is inside. */
const GENERIC = /^(?:src|lib|libs|source|sources|main|app|apps|java|kotlin|scala|php|internal|pkg|packages|crates|include|common|code|python|js|ts|public|core|impl)$/i;
/** Files that speak for their directory. */
const FRONT = /^(?:index\.[cm]?[jt]sx?|mod\.rs|lib\.rs|main\.\w+|__init__\.py|doc\.go|package-info\.java)$/;

/** Text as a code span. */
export const tick = (name: string) => `\`${name.replaceAll("`", "'")}\``;
const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
export function sentenceList(items: readonly string[]): string {
  return items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}
const upper = (text: string) => /^[a-z][a-z'-]*(?:[\s,]|$)/.test(text) ? text[0]!.toUpperCase() + text.slice(1) : text;
/** Verbs that doc comments open with. Any other capital may be a name. */
const VERB = /^(?:Accept|Add|Adjust|Advance|Allocate|Allow|Append|Apply|Assert|Assign|Attach|Await|Begin|Bind|Build|Calculate|Call|Cancel|Change|Check|Clean|Clear|Close|Collect|Combine|Compare|Compile|Compute|Configure|Connect|Construct|Convert|Copy|Count|Create|Decide|Decode|Define|Delete|Describe|Detect|Determine|Disable|Dispatch|Display|Do|Draw|Drop|Emit|Enable|Encode|End|Ensure|Evaluate|Execute|Expand|Extract|Fetch|Fill|Filter|Find|Finish|Flush|Fold|Follow|Format|Generate|Get|Give|Group|Handle|Hash|Ignore|Implement|Import|Increment|Indicate|Initiali[sz]e|Insert|Install|Invoke|Join|Keep|Launch|List|Listen|Load|Lock|Log|Look|Make|Map|Mark|Match|Merge|Move|Normali[sz]e|Notify|Open|Parse|Pass|Perform|Pick|Prepare|Print|Process|Produce|Provide|Push|Put|Queue|Raise|Read|Receive|Record|Redirect|Register|Release|Remove|Render|Replace|Report|Represent|Request|Reset|Resolve|Respond|Restore|Retrieve|Return|Reverse|Rewrite|Run|Save|Scan|Schedule|Search|Select|Send|Seriali[sz]e|Set|Show|Sign|Skip|Sort|Specify|Split|Start|Stop|Store|Strip|Submit|Switch|Take|Tell|Test|Throw|Transform|Translate|Trigger|Trim|Try|Turn|Unlock|Update|Use|Validate|Verify|Wait|Walk|Whether|Wrap|Write|Common|Base|Main|Internal|Simple|Default|Current|Global|Shared|Generic|Basic|Optional|Custom|Extra|Various|Server|Client|State|Enumeration|Serializer|Helper|Helpers|Utility|Utilities|Interface|Abstract|Class|Function|Method|Wrapper|Container|Information|Options|Settings|Configuration|Intercept|How|What|Which|Where|When|While|If|In|On|At|By|For|From|To|With|Given|Can|May|Must|Used|Called|Every|Each|All|One|Some|Any|Most|These|Those|It|Name|Names|Number|Text|True|False)$/;
/** A sentence with its first word in lower case, to follow a colon; names and abbreviations keep their capitals. */
export function lower(text: string): string {
  const [word] = text.split(/[\s,]/, 1);
  return /^(?:An?|The|This|[A-Z][a-z]+(?:s|es|ed))$/.test(word!) || VERB.test(word!) ? text[0]!.toLowerCase() + text.slice(1) : text;
}

export function clusterModules(input: ModuleInput): { of: number[]; modules: ModuleInfo[] } {
  const { files, links, ranks, manifests, resolver, repoName, subpath } = input;
  const packageDirs = new Set(manifests.map((manifest) => manifest.dir));
  const codeOf = (at: number) => files[at]!.analysis.masked ? files[at]!.analysis.code : 0;
  const isSource = (at: number) => files[at]!.category === "source" && codeOf(at) > 0;
  const weight = (cluster: Cluster) => cluster.files.reduce((sum, at) => sum + codeOf(at), 0);

  /** Of everything that is the project's own code, how much is in these files. */
  const ownCode = (members: readonly number[]) => members.reduce((sum, at) => sum + (isSource(at) && !isExamplePath(files[at]!.path) ? codeOf(at) : 0), 0);

  const clusters = new Map<string, Cluster>();
  const place = (path: string, at: number[], tree?: ModuleKind) => {
    const known = clusters.get(path);
    if (known) known.files.push(...at); else clusters.set(path, { path, files: [...at], ...(tree ? { tree } : {}) });
  };
  files.forEach(({ path }, at) => {
    const inside = subpath ? subpath.split("/").length : 0;
    const segments = directoryOf(path).split("/").filter(Boolean);
    // Below `src/main/java` the directories spell a package name.
    const spelled = segments.findIndex((segment, depth) => depth >= 2 && /^(?:java|kotlin|scala|groovy)$/.test(segment) && segments[depth - 2] === "src");
    for (let depth = inside; depth < (spelled < 0 ? segments.length : spelled); depth += 1) {
      const tree = TREES.find(([, pattern]) => pattern.test(segments[depth]!));
      if (tree) { place(segments.slice(0, depth + 1).join("/"), [at], tree[0]); return; }
    }
    place(directoryOf(path), [at]);
  });

  const kindOf = ({ files: members, tree }: Cluster): ModuleKind => {
    if (tree) return tree;
    if (members.some((at) => isSource(at) && !isExamplePath(files[at]!.path))) return "source";
    if (members.some(isSource)) return "example";
    const count = (category: string) => members.filter((at) => files[at]!.category === category).length;
    if (count("test")) return "test";
    return count("docs") > count("config") + count("build") ? "docs" : "config";
  };
  const above = (path: string): string[] => { const out: string[] = []; for (let at = path; at;) { at = directoryOf(at); out.push(at); } return out; };
  const absorb = (from: Cluster, into: string) => { clusters.delete(from.path); place(into, from.files); };
  const below = (path: string) => [...clusters.values()].filter((cluster) => cluster.path.startsWith(`${path}/`) && !cluster.tree);
  const deepestFirst = () => [...clusters.values()].sort((a, b) => b.path.split("/").length - a.path.split("/").length || compareText(a.path, b.path));

  // What sits in `.github` or `.vscode` belongs to the project as a whole.
  for (const cluster of deepestFirst()) if (cluster.path.split("/").some((segment) => segment.startsWith("."))) absorb(cluster, cluster.path.split("/").slice(0, cluster.path.split("/").findIndex((segment) => segment.startsWith("."))).join("/"));
  // A package is one place: its settings, and the `src` or `lib` its code is kept in.
  for (const cluster of deepestFirst()) {
    if (cluster.tree || !cluster.path) continue;
    const home = above(cluster.path).filter(Boolean).find((path) => packageDirs.has(path) && cluster.path.slice(path.length + 1).split("/").every((segment) => /^(?:src|lib|source|main)$/.test(segment)));
    if (home) absorb(cluster, home);
  }
  // A few settings files do not make a module; they belong to what they configure.
  for (const cluster of deepestFirst()) {
    if (!cluster.path || cluster.tree || !["config", "docs"].includes(kindOf(cluster)) || (cluster.files.length >= 10 && !packageDirs.has(cluster.path))) continue;
    absorb(cluster, above(cluster.path).find((path) => clusters.has(path)) ?? "");
  }
  // Nor does one short file make a module, unless it is a package of its own.
  for (const cluster of deepestFirst()) {
    if (!cluster.path || cluster.tree || packageDirs.has(cluster.path) || cluster.files.filter(isSource).length > 1 || weight(cluster) >= 150) continue;
    const within = above(cluster.path);
    const home = within.slice(0, within.findIndex((path) => packageDirs.has(path)) + 1 || undefined).find((path) => path && clusters.has(path) && !clusters.get(path)!.tree);
    if (home) absorb(cluster, home);
  }
  // A short file above a single directory of code opens that directory.
  for (const cluster of deepestFirst()) {
    const inside = cluster.path && !cluster.tree && clusters.has(cluster.path) ? below(cluster.path) : [];
    if (inside.length === 1 && ownCode(cluster.files) < 80 && !packageDirs.has(inside[0]!.path)) absorb(inside[0]!, cluster.path);
  }
  // Many directories of a file or two each are one collection: `middleware/cors`, `middleware/jwt`, ...
  for (const parent of [...new Set(deepestFirst().map(({ path }) => directoryOf(path)))].sort((a, b) => b.split("/").length - a.split("/").length || compareText(a, b))) {
    if (!parent || packageDirs.has(parent)) continue;
    const beside = [...clusters.values()].filter((cluster) => directoryOf(cluster.path) === parent && !cluster.tree && !packageDirs.has(cluster.path));
    const upTo = (most: number) => beside.filter((cluster) => cluster.files.filter(isSource).length <= most);
    if (upTo(2).length >= 5) for (const cluster of upTo(5)) absorb(cluster, parent);
  }
  // A map with too many places on it shows none of them.
  const cap = Math.min(40, Math.max(16, 12 + Math.floor(files.length / 40)));
  while (clusters.size > cap) {
    // Either one directory joins the module above it, or all those below one directory become one. What costs least is
    // the merge that hides the least code; two packages have less to do with each other than two directories do.
    const cost = (cluster: Cluster) => (weight(cluster) + 40 * cluster.files.length) * (packageDirs.has(cluster.path) ? 4 : 1);
    const merges: Array<{ into: string; from: Cluster[]; cost: number }> = [];
    const beside = new Map<string, Cluster[]>();
    for (const cluster of clusters.values()) {
      if (!cluster.path) continue;
      const home = above(cluster.path).find((path) => clusters.has(path)) ?? "";
      if (home) merges.push({ into: home, from: [cluster], cost: cost(cluster) });
      for (const path of above(cluster.path).slice(0, -1)) {
        if (home && !path.startsWith(`${home}/`)) break;
        const group = beside.get(path);
        if (group) group.push(cluster); else beside.set(path, [cluster]);
      }
    }
    for (const [into, from] of beside) if (from.length > 1) { const costs = from.map(cost); merges.push({ into, from, cost: costs.reduce((sum, one) => sum + one, 0) - Math.max(...costs) }); }
    const [first] = merges.sort((a, b) => a.cost - b.cost || b.into.length - a.into.length || compareText(a.into, b.into) || compareText(a.from[0]!.path, b.from[0]!.path));
    if (first) { for (const cluster of first.from) absorb(cluster, first.into); continue; }
    const [least] = [...clusters.values()].filter(({ path }) => path).sort((a, b) => cost(a) - cost(b) || compareText(a.path, b.path));
    if (!least) break;
    absorb(least, "");
  }

  const ordered = [...clusters.values()].sort((a, b) => compareText(a.path || ".", b.path || "."));
  const of = new Array<number>(files.length).fill(0);
  ordered.forEach(({ files: members }, module) => { members.sort((a, b) => a - b); for (const at of members) of[at] = module; });

  const between = ordered.map(() => new Map<number, { edges: number; firm: number }>());
  links.edges.forEach((edges, from) => {
    for (const { to, loose } of edges) if (of[to] !== of[from]) {
      const known = between[of[from]!]!.get(of[to]!) ?? { edges: 0, firm: 0 };
      between[of[from]!]!.set(of[to]!, { edges: known.edges + 1, firm: known.firm + (loose ? 0 : 1) });
    }
  });
  const dependsOn = between.map((targets) => [...targets].map(([to, { edges }]) => ({ to, edges })).sort((a, b) => b.edges - a.edges || a.to - b.to));
  const layers = layersOf(between.map((targets) => [...targets].map(([to, { firm }]) => firm ? { to } : { to, loose: true as const })));
  const kinds = ordered.map(kindOf);
  const all = ownCode(files.map((_, at) => at));
  // The root is only the front door when the code is kept in directories below it.
  const isFrontDoor = ordered.map(({ path, files: members }, module) => !path && (kinds[module] !== "source" || ownCode(members) * 4 < all));
  const names = nameModules(ordered, isFrontDoor, manifests, resolver, repoName, of, files);
  const purposes = describeModules({ ...input, ordered, kinds, names, of, dependsOn, isFrontDoor, ownCode });

  const modules = ordered.map(({ path, files: members }, module): ModuleInfo => {
    const lines = new Map<string, number>();
    for (const at of members) { const { language, lines: count } = files[at]!.analysis; if (language && (files[at]!.category === "source" || files[at]!.category === "test" || kinds[module] !== "source")) lines.set(language, (lines.get(language) ?? 0) + count); }
    return {
      path: path || ".", name: names[module]!, kind: kinds[module]!, ...purposes[module]!,
      files: members.length, lines: members.reduce((sum, at) => sum + files[at]!.analysis.lines, 0),
      languages: [...lines].sort((a, b) => b[1] - a[1] || compareText(a[0], b[0])).slice(0, 3).map(([language]) => language),
      dependsOn: dependsOn[module]!, layer: layers[module]!,
      keyFiles: keyFiles(members, kinds[module]!, files, ranks, links).slice(0, 5),
    };
  });
  return { of, modules };
}

/** A module's files with the ones that matter most first. */
function keyFiles(members: readonly number[], kind: ModuleKind, files: readonly LinkFile[], ranks: readonly number[], links: Links): number[] {
  const own = kind === "source" || kind === "example" ? "source" : kind === "test" ? "test" : "docs";
  const front = (at: number) => Number(own === "docs" ? /^(?:readme|index)\b/i.test(baseName(files[at]!.path)) : FRONT.test(baseName(files[at]!.path)));
  // Nothing depends on a test or an example, so their size and reach have to speak for them.
  const worth = (at: number) => own === "source" && kind === "source" ? ranks[at]! : links.edges[at]!.length * 20 + files[at]!.analysis.code;
  return [...members].sort((a, b) => Number(files[b]!.category === own) - Number(files[a]!.category === own) || (own === "docs" ? front(b) - front(a) : 0) || worth(b) - worth(a) || a - b);
}

/** The file that speaks for a package, and so says which module is its main one. */
function mainFile(manifest: Manifest, resolver: Resolver): string | null {
  return resolver.packageFile(manifest) ?? manifest.entries.map((entry) => resolver.declaredFile(manifest, entry.target)).find((path) => path !== null) ?? null;
}

function shortName({ kind, name }: Manifest): string {
  if (!name) return "";
  return kind === "go" ? name.split("/").filter((part) => !/^v\d+$/.test(part)).pop()! : name;
}

function nameModules(ordered: readonly Cluster[], isFrontDoor: readonly boolean[], manifests: readonly Manifest[], resolver: Resolver, repoName: string, of: readonly number[], files: readonly LinkFile[]): string[] {
  const position = new Map(files.map(({ path }, at) => [path, at]));
  const byPackage = new Map<number, string>();
  for (const manifest of [...manifests].sort((a, b) => a.dir.length - b.dir.length)) {
    const file = mainFile(manifest, resolver);
    const module = file ? of[position.get(file) ?? -1] : undefined;
    const name = shortName(manifest);
    // Only a directory whose own name says nothing takes the package's.
    if (module !== undefined && name && ordered[module]!.path && within(ordered[module]!.path, manifest.dir) && (ordered[module]!.path === manifest.dir || GENERIC.test(baseName(ordered[module]!.path))) && !byPackage.has(module)) byPackage.set(module, name);
  }
  const candidates = ordered.map(({ path }, module): string[] => {
    if (!path) return [isFrontDoor[module] ? "top level" : repoName];
    const segments = path.split("/");
    const ways = segments.map((_, at) => segments.slice(segments.length - 1 - at).join("/"));
    const own = byPackage.get(module);
    return [...(own ? [own] : []), ...ways.filter((_, at) => !GENERIC.test(segments[segments.length - 1 - at]!) || at === segments.length - 1), path];
  });
  const count = new Map<string, number>();
  for (const [first] of candidates) count.set(first!, (count.get(first!) ?? 0) + 1);
  const taken = new Set<string>();
  return candidates.map((ways, module) => {
    const path = ordered[module]!.path || ".";
    const isOnly = (name: string) => count.get(name) === 1 || name === path;
    const name = ways.find((way) => isOnly(way) && !taken.has(way)) ?? ways.find((way) => way.includes("/") && !taken.has(way)) ?? path;
    taken.add(name);
    return name.slice(0, 200);
  });
}

const within = (path: string, directory: string) => !directory || path === directory || path.startsWith(`${directory}/`);

interface Description { purpose: string; purposeSource: PurposeSource }

/** Whether two descriptions have a word in common, by how it begins. Yes as well when one of them says too little to tell. */
function isAlike(one: string, other: string): boolean {
  const [first, second] = [one, other].map((text) => new Set((text.toLowerCase().match(/[a-z]{4,}/g) ?? []).map((word) => word.slice(0, 4))));
  return first!.size < 3 || second!.size < 3 || [...first!].some((start) => second!.has(start));
}

/** What the project's own overview documents say about directories: map tables, bullet lists and drawn trees. */
export function directoryNotes(documents: readonly string[]): Map<string, string> {
  const notes = new Map<string, string>();
  const note = (raw: string, text: string) => {
    const path = raw.replace(/^\.?\//, "").replace(/(?:\/\*{1,2})?\/?$/, "");
    const words = upper(firstSentence(text.replace(/^[\s:–—-]+/, ""), MAX_PURPOSE));
    // A row that says which command to run there does not say what the directory is for.
    const isProse = words.split(" ").length >= 3 && !/^\S+:|^`/.test(words);
    if (path && path !== "." && !/[*{}<>]/.test(path) && isProse && !notes.has(path)) notes.set(path, words);
  };
  for (const text of documents) {
    const branch: Array<{ column: number; name: string }> = [];
    for (const raw of text.split("\n")) {
      const line = raw.slice(0, 1000);
      const drawn = /^([\s│|]*)[├└]─*\s*([\w@.-]+)\/?(?:\s+(?:#|\/\/|—|–|-|←|:|\()?\s*(.*))?$/.exec(line);
      if (drawn) {
        const column = drawn[1]!.length;
        while (branch.length && branch.at(-1)!.column >= column) branch.pop();
        branch.push({ column, name: drawn[2]! });
        if (drawn[3]) note(branch.map(({ name }) => name).join("/"), drawn[3].replace(/\)$/, ""));
        continue;
      }
      if (!/[├└│]/.test(line)) branch.length = 0;
      const cells = line.trim().startsWith("|") ? line.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map((cell) => cell.trim()) : null;
      if (cells) {
        const at = cells.findIndex((cell) => /^\**\[?`?[\w@./*-]+\/?`?\]?(?:\([^)]*\))?\**$/.test(cell) && /[/`]/.test(cell));
        const rest = cells.slice(at + 1).find((cell) => cell.split(" ").length >= 3);
        if (at >= 0 && rest) note(plainWords(cells[at]!).replace(/[`*[\]]/g, ""), rest);
        continue;
      }
      const item = /^\s*(?:[-*+]|\d+[.)]|#{2,6})\s+\**\[?`?((?:[\w@.-]+\/)+[\w@.*-]*|[\w@.-]+(?=`))`?\]?(?:\([^)]*\))?\**\s*(?:[:–—-]|\bis\b|\bare\b|(?=[a-z]+s\s))\s*(.+)$/.exec(line);
      if (item) note(item[1]!, item[2]!);
    }
  }
  return notes;
}

function describeModules(input: ModuleInput & { ordered: readonly Cluster[]; kinds: readonly ModuleKind[]; names: readonly string[]; of: readonly number[]; dependsOn: ReadonlyArray<ReadonlyArray<{ to: number; edges: number }>>; isFrontDoor: readonly boolean[]; ownCode: (members: readonly number[]) => number }): Description[] {
  const { files, links, ranks, manifests, resolver, read, repoName, ordered, kinds, names, of, dependsOn, isFrontDoor, ownCode } = input;
  const position = new Map(files.map(({ path }, at) => [path, at]));
  const overview = files.map(({ path }) => path).filter((path) => /^(?:docs\/)?(?:readme|agents|claude|contributing|architecture|structure|overview|development|hacking)[^/]*\.(?:md|markdown|rst|txt)$/i.test(path))
    .sort((a, b) => Number(/^docs\//i.test(a)) - Number(/^docs\//i.test(b)) || Number(!/^(?:docs\/)?readme/i.test(a)) - Number(!/^(?:docs\/)?readme/i.test(b)) || compareText(a, b));
  const notes = directoryNotes(overview.map((path) => read(path) ?? ""));
  const said = (text: string, source: PurposeSource): Description | null => {
    const words = clip(text.trim(), MAX_PURPOSE);
    return words.replace(/`[^`]*`/g, "x").split(/\s+/).length >= 3 ? { purpose: upper(/[\p{L}\p{N})`”"']$/u.test(words) && words.length < MAX_PURPOSE ? `${words}.` : words), purposeSource: source } : null;
  };

  const front = files.find(({ path, category }) => category === "docs" && /^readme(?:\.\w+)?$/i.test(path));
  const introduction = front ? describingParagraph(read(front.path) ?? "") : "";
  /** Package descriptions go to the module that holds the package's own code. */
  const described = new Map<number, string>();
  for (const manifest of manifests) {
    // Some only say what the file with the description itself is there for.
    if (!manifest.description || (manifest.dir === "" && !isAlike(manifest.description, introduction))) continue;
    const file = mainFile(manifest, resolver);
    const main = file ? of[position.get(file) ?? -1] : undefined;
    const holds = (module: number | undefined) => module !== undefined && kinds[module] === "source" && !isFrontDoor[module] && within(ordered[module]!.path, manifest.dir);
    // An `index.js` at the top leads into the directory with the code, which is what the description is about.
    const plain = (text: string) => text.toLowerCase().replace(/^.*\//, "").replace(/[^a-z\d]/g, "");
    const isNamesake = (module: number) => Number(plain(ordered[module]!.path) === plain(manifest.name ?? "") || plain(ordered[module]!.path) === plain(repoName));
    const depth = (module: number) => ordered[module]!.path.split("/").length;
    const likely = ordered.map((_, module) => module).filter(holds).sort((a, b) => isNamesake(b) - isNamesake(a) || depth(a) - depth(b) || ownCode(ordered[b]!.files) - ownCode(ordered[a]!.files) || a - b)[0];
    const module = holds(main) ? main : likely;
    if (module !== undefined && !described.has(module)) described.set(module, manifest.description);
  }

  return ordered.map((cluster, module) => {
    const { path, files: members } = cluster;
    const kind = kinds[module]!;
    // The root's README speaks for the whole project; it describes the root module only when the code lives there.
    if (!isFrontDoor[module]) {
      const readme = members.find((at) => files[at]!.category === "docs" && directoryOf(files[at]!.path) === path && /^readme(?:\.\w+)?$/i.test(baseName(files[at]!.path)));
      const opening = readme === undefined ? "" : firstSentence(describingParagraph(read(files[readme]!.path) ?? ""), MAX_PURPOSE);
      const front = members.filter((at) => directoryOf(files[at]!.path) === path && files[at]!.analysis.facts.summary && (FRONT.test(baseName(files[at]!.path)) || baseName(files[at]!.path).replace(/\.\w+$/, "") === baseName(path) || /^Package \w+ /.test(files[at]!.analysis.facts.summary!)))
        .sort((a, b) => Number(/^Package \w+ /.test(files[b]!.analysis.facts.summary!)) - Number(/^Package \w+ /.test(files[a]!.analysis.facts.summary!)) || ranks[b]! - ranks[a]! || a - b)[0];
      const comment = front === undefined ? "" : files[front]!.analysis.facts.summary!.replace(/^Package \w+ (?:is|are) /, "").replace(/^Package \w+ /, "");
      const noted = notes.get(path) ?? notes.get(path.replace(/\/(?:src|lib)$/, "")) ?? "";
      const found = said(noted, "readme") ?? (path ? said(opening, "readme") : null) ?? said(described.get(module) ?? "", "manifest") ?? (kind === "source" ? said(comment, "doc-comment") : null) ?? (path ? null : said(opening, "readme"));
      if (found) return found;
    }
    return { purpose: clip(derived(cluster, module, kind), MAX_PURPOSE), purposeSource: "derived" };
  });

  /** A purpose put together from what the module's files define, and who uses them. */
  function derived({ path, files: members }: Cluster, module: number, kind: ModuleKind): string {
    const inside = (at: number) => { const { path: full } = files[at]!; return path && full.startsWith(`${path}/`) ? full.slice(path.length + 1) : full; };
    const label = (at: number) => tick(inside(at));
    const some = (items: readonly string[], limit: number, rest = "more") => items.length > limit + 1 ? `${items.slice(0, limit).join(", ")} and ${items.length - limit} ${rest}` : sentenceList(items);
    /** Directories directly inside, with the most lines first. */
    const parts = (of: readonly number[]) => {
      const lines = new Map<string, number>();
      for (const at of of) { const [first, ...rest] = inside(at).split("/"); if (rest.length) lines.set(first!, (lines.get(first!) ?? 0) + files[at]!.analysis.lines); }
      return [...lines].sort((a, b) => b[1] - a[1] || compareText(a[0], b[0])).map(([name]) => name);
    };
    const sources = members.filter((at) => files[at]!.category === "source");
    if (isFrontDoor[module]) {
      const main = ordered.map((_, at) => at).filter((at) => kinds[at] === "source" && at !== module).sort((a, b) => ownCode(ordered[b]!.files) - ownCode(ordered[a]!.files) || a - b).map((at) => tick(names[at]!));
      const settings = members.some((at) => files[at]!.category === "build" || files[at]!.category === "config");
      const holds = ["the README", ...(settings ? ["project settings"] : []), ...sources.filter((at) => files[at]!.analysis.masked && !inside(at).includes("/")).slice(0, 2).map(label)];
      return `What you see first in ${tick(repoName)}: ${sentenceList(holds)}.${main.length ? ` The code itself is in ${some(main, 3)}.` : ""}`;
    }
    if (kind === "test") {
      const count = new Map<number, number>();
      const tests = members.filter((at) => files[at]!.category === "test");
      for (const at of tests) links.covers[at]!.slice(0, 3).forEach((to, step) => count.set(to, (count.get(to) ?? 0) + 3 - step));
      const subjects = [...count].sort((a, b) => b[1] - a[1] || ranks[b[0]]! - ranks[a[0]]! || a[0] - b[0]).slice(0, 3).map(([at]) => tick(files[at]!.path));
      if (tests.length === 1) return `One test file, ${label(tests[0]!)}${subjects.length ? `, which exercises ${sentenceList(subjects)}` : ""}.`;
      return `${upper(plural(tests.length || members.length, tests.length ? "test file" : "file"))}${subjects.length ? `, most of them exercising ${sentenceList(subjects)}` : ""}.`;
    }
    if (kind === "example") {
      const shown = [...new Set(members.map((at) => inside(at).split("/")).filter((steps) => steps.length > 1 || /\.\w+$/.test(steps[0]!)).map((steps) => steps[0]!).filter((name) => !/^(?:readme|index|package\.json|\.)/i.test(name)))].sort(compareText);
      const what = /bench/i.test(baseName(path)) ? "Speed measurements" : "Small programs that show the project in use";
      return shown.length ? `${what}: ${some(shown.map(tick), 5)}.` : `${what}.`;
    }
    if (kind === "docs") {
      const titles = keyFiles(members, kind, files, ranks, links).filter((at) => files[at]!.category === "docs").flatMap((at) => files[at]!.analysis.facts.symbols[0]?.name ?? []).filter((title) => title.length < 60);
      return titles.length ? `Documents such as ${some([...new Set(titles)].map((title) => `“${title}”`), 4)}.` : `${plural(members.length, "document")} about the project.`;
    }
    if (kind === "config" && path) {
      const isPages = members.filter((at) => /^(?:html|css|scss|less|sass|template|xml)$/.test(files[at]!.analysis.language ?? "")).length * 3 > members.length;
      const directories = parts(members);
      return `${isPages ? "Pages, styles and settings" : "Settings and data"}: ${some((directories.length > 2 ? directories : members.map(inside)).map(tick), 4)}.`;
    }

    const users = ordered.map((_, from) => ({ from, edges: dependsOn[from]!.find(({ to }) => to === module)?.edges ?? 0 })).filter(({ from, edges }) => edges && kinds[from] === "source").sort((a, b) => b.edges - a.edges || a.from - b.from).map(({ from }) => tick(names[from]!));
    const uses = dependsOn[module]!.filter(({ to }) => kinds[to] === "source").map(({ to }) => tick(names[to]!));
    const place = users.length ? ` Used by ${some(users, 3)}.` : uses.length ? ` Builds on ${some(uses, 3)}.` : "";
    const offered = sources.flatMap((at) => {
      const { symbols } = files[at]!.analysis.facts;
      // A class in a namespace is as much the module's own as one outside.
      const spaces = new Set(symbols.filter((symbol) => symbol.kind === "module").map((symbol) => symbol.name));
      return symbols.flatMap((symbol, position) => (!symbol.parent || spaces.has(symbol.parent)) && symbol.kind !== "heading" && symbol.kind !== "module" && !/^(?:main|init|default|setup|register|index|_+|__\w+__)$/i.test(symbol.name)
        ? [{ symbol, at, score: (links.uses[at]!.get(position) ?? 0) * 4 + (symbol.exported ? 6 : 0) + (symbol.doc ? 1 : 0) + (/^(?:constant|variable)$/.test(symbol.kind) ? -8 : 0) + Math.min(6, (symbol.endLine - symbol.line) / 40) + ranks[at]! / 100_000 }] : []);
    }).sort((a, b) => b.score - a.score || a.at - b.at || a.symbol.line - b.symbol.line);
    const unique = [...new Map(offered.map((item) => [item.symbol.name, item])).values()];
    const directories = parts(sources);
    const spread = sources.filter((at) => inside(at).includes("/")).length;
    const layout = directories.length >= 4 && spread * 2 > sources.length ? `One directory each for ${some(directories.map(tick), 3)}. ` : "";
    // Notebooks and scripts name little; then the files say more than what they define.
    if (!unique.length || (unique.length < 3 && sources.length > 5)) {
      const isShell = sources.length > 0 && sources.every((at) => /^(?:shell|fish|powershell|batch)$/.test(files[at]!.analysis.language ?? ""));
      return `${layout || `${isShell ? "Shell scripts:" : "Holds"} ${some(sources.map(label), 4)}.`}${place}`.trim();
    }
    const lead = unique.slice(0, 5).map(({ symbol }) => ({ name: symbol.name, says: aboutSymbol(symbol.name, symbol.doc ?? "") })).find(({ says }) => says);
    return `${layout}Defines ${some(unique.map(({ symbol }) => tick(symbol.name)), 3)}.${lead ? ` ${lead.says}` : ""}${place}`;
  }
}

/** One sentence about a symbol from its doc comment: "`Frame`: a frame in the Redis protocol." or "`Footer` encapsulates ..." */
export function aboutSymbol(name: string, doc: string): string {
  const words = doc.replace(/`[^`]*`/g, "x").split(/\s+/);
  // "The name" above `name`, or "Sets the title" above `setTitle`, says nothing new.
  const isEcho = words.every((word) => { const plain = word.toLowerCase().replace(/[^a-z0-9]|s?$/g, ""); return plain.length < 4 || name.toLowerCase().includes(plain); });
  if (words.length < 3 || isEcho || /^(?:todo|fixme|deprecated|see|note|internal)\b|:$/i.test(doc)) return "";
  const end = doc.endsWith("…") ? "…" : ".";
  const text = doc.replace(/[.…]+$/, "").replace(/^This (?:function|method|class|type|struct|module|file|helper) (?=[a-z]+s\b)/, `${name} `);
  const [subject, ...rest] = text.split(" ");
  if (subject!.replace(/^[`*]+|[`*(),:]+$/g, "").replace(/^.*(?:::|[.#])(?=\w)/, "").toLowerCase() === name.toLowerCase() && rest.length > 2) {
    const said = rest.join(" ");
    const being = /^(?:is|are)\s+(.*)$/.exec(said)?.[1];
    if (being) return `${tick(name)}: ${being}${end}`;
    if (/^(?!(?:this|its|as|has|was|does|s|us|is|always|unless|plus|less|across|class|process|access|pass|status)\b)[a-z]+s\b|^(?:will|can|may|must|should)\b/.test(said)) return `${tick(name)} ${said}${end}`;
  }
  return `${tick(name)}: ${lower(text)}${end}`;
}
