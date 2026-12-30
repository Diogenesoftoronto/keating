/** Turns the web app's icons into the Rust source that the kit draws them from. */
import { GLYPHS } from "../../../web/src/design-system/glyphs/data.js";
import type { GlyphNode } from "../../../web/src/design-system/glyphs/types.js";

type Layer = "ink" | "accent";

const layerOf = (node: GlyphNode): Layer => (node.role === "accent" || node.role === "accentFill" ? "accent" : "ink");

function draw(node: GlyphNode, layer: Layer): string {
  if (node.tag !== "g" && layerOf(node) !== layer) return "";
  const inside = (node.children ?? []).map((child) => draw(child, layer)).join("");
  if (node.tag === "g" && !inside) return "";
  const paint = node.role === "fill" || node.role === "accentFill" ? { fill: "#000", stroke: "none" } : {};
  const attributes = Object.entries({ ...node.attributes, ...paint }).map(([name, value]) => ` ${name}="${value}"`).join("");
  return inside ? `<${node.tag}${attributes}>${inside}</${node.tag}>` : `<${node.tag}${attributes}/>`;
}

export function glyphsForRust(): string {
  const icons = Object.entries(GLYPHS).map(([name, { nodes }]) => {
    const layer = (which: Layer) => (nodes as GlyphNode[]).map((node) => draw(node, which)).join("");
    return { variant: name[0]!.toUpperCase() + name.slice(1), name, ink: layer("ink"), accent: layer("accent") };
  });
  return `// Written by desktop/scripts/record-glyphs.ts from web/src/design-system/glyphs/data.ts. Do not edit it by hand.

/// The web app's icons.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Glyph {
${icons.map(({ variant }) => `    ${variant},\n`).join("")}}

/// Every icon, in this order.
pub const ALL: [Glyph; ${icons.length}] = [
${icons.map(({ variant }) => `    Glyph::${variant},\n`).join("")}];

/// For each icon its name, what is drawn in the colour of the text, and what lights up.
pub(super) const DRAWINGS: [(&str, &str, &str); ${icons.length}] = [
${icons.map(({ name, ink, accent }) => `    ("${name}", r##"${ink}"##, r##"${accent}"##),\n`).join("")}];
`;
}
