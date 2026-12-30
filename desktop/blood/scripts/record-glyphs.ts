/**
 * Writes the web app's icons into the Blood source that the app draws them from:
 *
 *   bun desktop/blood/scripts/record-glyphs.ts
 *
 * Each icon has two layers. The accent lights up when its button is pointed at or chosen; everything else keeps the
 * colour of the text.
 */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { GLYPHS } from "../../../web/src/design-system/glyphs/data.js";
import type { GlyphNode } from "../../../web/src/design-system/glyphs/types.js";

/** The outline of one element as a path. */
function pathOf({ tag, attributes }: GlyphNode): string {
	const known: Record<string, string[]> = { path: ["d"], rect: ["x", "y", "width", "height", "rx"], circle: ["cx", "cy", "r"] };
	const names = Object.keys(attributes ?? {});
	if (!known[tag] || names.some((name) => !known[tag]!.includes(name))) throw new Error(`An icon has a ${tag} with ${names.join(", ")}.`);
	const at = (name: string) => Number(attributes?.[name] ?? 0);
	if (tag === "path") return String(attributes?.d);
	if (tag === "circle") return `M${at("cx") - at("r")} ${at("cy")}a${at("r")} ${at("r")} 0 1 0 ${2 * at("r")} 0a${at("r")} ${at("r")} 0 1 0 ${-2 * at("r")} 0z`;
	const [wide, high, round] = [at("width"), at("height"), at("rx")];
	if (!round) return `M${at("x")} ${at("y")}h${wide}v${high}h${-wide}z`;
	const corner = (x: number, y: number) => `a${round} ${round} 0 0 1 ${x} ${y}`;
	return `M${at("x") + round} ${at("y")}h${wide - 2 * round}${corner(round, round)}v${high - 2 * round}${corner(-round, round)}h${2 * round - wide}${corner(-round, -round)}v${2 * round - high}${corner(round, -round)}z`;
}

/** What one layer draws: a path of lines, and behind a `=` one that is filled. */
function layer(nodes: readonly GlyphNode[], accent: boolean): string {
	const all: GlyphNode[] = [];
	const collect = (node: GlyphNode) => { if (node.tag === "g") node.children?.forEach(collect); else all.push(node); };
	nodes.forEach(collect);
	const mine = all.filter(({ role }) => (role === "accent" || role === "accentFill") === accent);
	const filled = ({ role }: GlyphNode) => role === "fill" || role === "accentFill";
	const lines = mine.filter((node) => !filled(node)).map(pathOf).join("");
	const areas = mine.filter(filled).map(pathOf).join("");
	return [lines, areas && `=${areas}`].filter(Boolean).join("\\n");
}

const icons = Object.entries(GLYPHS).map(([name, { nodes }]) => ({
	name: name[0]!.toUpperCase() + name.slice(1), ink: layer(nodes as readonly GlyphNode[], false), accent: layer(nodes as readonly GlyphNode[], true),
}));
const file = fileURLToPath(new URL("../glyphs.blood", import.meta.url));
writeFileSync(file, `/// The web app's icons. Written by scripts/record-glyphs.ts from web/src/design-system/glyphs/data.ts: do not edit them
/// by hand.
namespace keating

@derive(Copy, Eq, Show)
pub enum Glyph {
${icons.map(({ name }) => `    ${name},\n`).join("")}}

/// What an icon draws in the colour of the text, and what lights up. \`native/window.h\` says how it is written.
pub fn Glyph.drawing(g: Glyph) -> (str, str) {
    match g {
${icons.map(({ name, ink, accent }) => `        .${name} => ("${ink}", "${accent}"),\n`).join("")}    }
}
`);
console.log(`wrote ${icons.length} icons`);
