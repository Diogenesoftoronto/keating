/** Picks which part of a repository to draw around the paths a scene talks about. */
import type { CodeExplainerChange } from "../../packages/learner-contracts/src/code-explainer.js";
import { codePointCompare } from "../../packages/learner-contracts/src/validation.js";

export interface TreeRow {
  kind: "directory" | "file" | "more";
  /** Empty for a `more` row. */
  path: string;
  name: string;
  depth: number;
  change?: CodeExplainerChange;
  children: TreeRow[];
}

interface Entry { name: string; path: string; children?: Map<string, Entry> }

function buildEntries(paths: readonly string[]): Entry {
  const root: Entry = { name: "", path: "", children: new Map() };
  for (const path of paths) {
    let parent = root;
    const names = path.split("/");
    names.forEach((name, index) => {
      const isFile = index === names.length - 1;
      let entry = parent.children!.get(name);
      if (!entry) parent.children!.set(name, entry = { name, path: names.slice(0, index + 1).join("/"), ...(isFile ? {} : { children: new Map() }) });
      else if (!isFile) entry.children ??= new Map();
      parent = entry;
    });
  }
  return root;
}

const byKindThenName = (left: Entry, right: Entry): number =>
  Number(!left.children) - Number(!right.children) || codePointCompare(left.name, right.name);

export const countRows = (rows: readonly TreeRow[]): number => rows.reduce((sum, row) => sum + 1 + countRows(row.children), 0);

/** Every row in the order it is drawn. */
export const flattenRows = (rows: readonly TreeRow[]): TreeRow[] => rows.flatMap((row) => [row, ...flattenRows(row.children)]);

/**
 * The folders that lead to `focus` and to everything that changed, with as many
 * neighbours for context as fit in `maximumRows`. When an update touches more
 * files than fit, the rest are counted instead of listed. Chains of folders with
 * nothing else to show share one row.
 */
export function buildTree(
  paths: readonly string[], focus: readonly string[], options: { root?: string; changes?: ReadonlyMap<string, CodeExplainerChange>; maximumRows: number },
): TreeRow[] {
  const { root: rootPath, changes = new Map(), maximumRows } = options;
  const shown = [...new Set([...paths, ...changes.keys()])].filter((path) => !rootPath || path.startsWith(`${rootPath}/`));
  let root = buildEntries(shown);
  for (const name of rootPath?.split("/") ?? []) root = root.children?.get(name) ?? root;
  const changed = [...changes.keys()];
  const holds = (entry: Entry, wanted: readonly string[]): boolean => wanted.some((path) => path === entry.path || path.startsWith(`${entry.path}/`));

  const rowsFor = (parent: Entry, depth: number, context: number, wanted: readonly string[]): TreeRow[] => {
    const entries = [...parent.children!.values()].sort(byKindThenName);
    const others = entries.filter((entry) => !holds(entry, wanted));
    const neighbours = new Set([...others.filter((entry) => holds(entry, changed)), ...others.filter((entry) => !holds(entry, changed))].slice(0, context));
    const kept = entries.filter((entry) => neighbours.has(entry) || holds(entry, wanted));
    const rows = kept.map((entry): TreeRow => {
      let last = entry;
      let name = entry.name;
      // Folders that only pass through to another folder read better as one path.
      while (last.children && !wanted.includes(last.path)) {
        const inside = [...last.children.values()];
        const next = inside.filter((child) => holds(child, wanted));
        if (next.length !== 1 || !next[0]!.children || (inside.length > 1 && context > 0)) break;
        last = next[0]!;
        name = `${name}/${last.name}`;
      }
      const change = changes.get(last.path);
      return {
        kind: last.children ? "directory" : "file", path: last.path, name, depth, ...(change ? { change } : {}),
        children: last.children && wanted.some((path) => path.startsWith(`${last.path}/`)) ? rowsFor(last, depth + 1, context, wanted) : [],
      };
    });
    const hidden = entries.length - kept.length;
    if (hidden > 0 && context > 0) rows.push({ kind: "more", path: "", name: `${hidden} more`, depth, children: [] });
    return rows;
  };
  for (const wanted of [[...focus, ...changed], focus]) {
    for (const context of [6, 4, 3, 2, 1, 0]) {
      const rows = rowsFor(root, 0, context, wanted);
      if (countRows(rows) <= maximumRows) return rows;
    }
  }
  return rowsFor(root, 0, 0, focus);
}
