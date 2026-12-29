/**
 * The map a film opens on, from the atlas of a repository: the whole of it, and
 * every level on the way to the code the film is about.
 */
import { CODE_EXPLAINER_LIMITS, type CodeExplainerMapBox, type CodeExplainerMapLevel, type CodeExplainerOutlineMap } from "../../packages/learner-contracts/src/code-explainer.js";
import { atlasPlate, linkKey, type Atlas, type AtlasNode } from "../codebase/atlas.js";
import { clean, trimLabel, trimSentences } from "./script.js";
import { revealHidden } from "./text.js";

const { mapBoxes, mapDepth, mapLinks, nodeLabel, note } = CODE_EXPLAINER_LIMITS;

/** The boxes a path is in, from the whole down to its own, or to the closest one when the index does not have it. */
function chainOf(atlas: Atlas, path: string): string[] {
  const chain: string[] = [];
  for (let node: AtlasNode | undefined = atlas.locate(path); node; node = node.parent === null ? undefined : atlas.nodes.get(node.parent)) chain.unshift(node.id);
  return chain;
}

/** A name that is too long loses its first folders, because its end says more. */
function labelOf({ name }: AtlasNode): string {
  const label = clean(revealHidden(name));
  if (label.length <= nodeLabel) return label;
  const folders = label.split("/");
  while (folders.length > 1 && folders.join("/").length > nodeLabel - 2) folders.shift();
  return trimLabel(`…/${folders.join("/")}`, nodeLabel);
}

interface Level { id: string; rows: AtlasNode[][]; links: Array<{ from: string; to: string }> }

/**
 * One level as the app draws it, or undefined when it is too crowded for a film.
 * The app lists tests, settings and smaller parts beside its drawing. Here the
 * ones that hold something of the film get a row of their own.
 */
function levelOf(atlas: Atlas, id: string, holding: ReadonlySet<string>): Level | undefined {
  const { rows, rest, around, links, implied } = atlasPlate(atlas, id);
  const beside = [...(rest ? [rest] : []), ...around].filter((node) => holding.has(node.id));
  const level = { id, rows: beside.length ? [...rows, beside] : rows, links: links.filter((link) => !implied.has(linkKey(link))).map(({ from, to }) => ({ from, to })) };
  return level.rows.flat().length <= mapBoxes && level.links.length <= mapLinks ? level : undefined;
}

/** The map for a film about some files, or undefined when it has no place for one of them or nothing to tell. */
export function mapOf(atlas: Atlas, paths: readonly string[]): CodeExplainerOutlineMap | undefined {
  const chains = paths.map((path) => chainOf(atlas, path));
  const levels: Level[] = [];
  for (let depth = 0; depth < mapDepth; depth++) {
    const id = chains[0]?.[depth];
    // Only as far down as every file still has a box to light, and never into a box of leftovers.
    if (id === undefined || !chains.every((chain) => chain[depth] === id && chain.length > depth + 1) || /~(?:rest|around)$/.test(id)) break;
    const level = levelOf(atlas, id, new Set(chains.map((chain) => chain[depth + 1]!)));
    if (!level) break;
    levels.push(level);
  }
  while (levels.length && levels.at(-1)!.rows.flat().length < 2) levels.pop();
  if (!levels.length) return undefined;

  const boxOf = (node: AtlasNode, inside: CodeExplainerMapLevel | undefined): CodeExplainerMapBox => {
    const purpose = trimSentences(revealHidden(node.purpose), note);
    return { id: node.id, label: labelOf(node), ...(purpose ? { purpose } : {}), lines: node.lines, ...(inside ? { inside } : {}) };
  };
  const whole = levels.reduceRight<CodeExplainerMapLevel | undefined>((inside, { rows, links }, depth) =>
    ({ rows: rows.map((row) => row.map((node) => boxOf(node, node.id === levels[depth + 1]?.id ? inside : undefined))), links }), undefined)!;
  return {
    name: labelOf(atlas.nodes.get("")!), whole, ...(levels.length > 1 ? { into: levels.at(-1)!.id } : {}),
    boxes: [...new Set(chains.map((chain) => chain[levels.length]!))],
  };
}
