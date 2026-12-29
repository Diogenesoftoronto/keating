/** Turns the web app's icons into the data that the Rust kit draws. */
import { GLYPHS } from "../../../web/src/design-system/glyphs/data.js";
import type { GlyphNode } from "../../../web/src/design-system/glyphs/types.js";

type Layer = "ink" | "accent";

const layerOf = (node: GlyphNode): Layer => (node.role === "accent" || node.role === "accentFill" ? "accent" : "ink");

function draw(node: GlyphNode, layer: Layer): string {
  if (node.tag !== "g" && layerOf(node) !== layer) return "";
  const inside = (node.children ?? []).map((child) => draw(child, layer)).join("");
  if (node.tag === "g" && !inside) return "";
  const paint = node.role === "fill" || node.role === "accentFill" ? { fill: "black", stroke: "none" } : {};
  const attributes = Object.entries({ ...node.attributes, ...paint }).map(([name, value]) => ` ${name}="${value}"`).join("");
  return inside ? `<${node.tag}${attributes}>${inside}</${node.tag}>` : `<${node.tag}${attributes}/>`;
}

export function glyphsForRust(): string {
  const lines = Object.entries(GLYPHS).map(([name, { nodes }]) => {
    const layer = (which: Layer) => (nodes as GlyphNode[]).map((node) => draw(node, which)).join("");
    return `  ${JSON.stringify(name)}: ${JSON.stringify([layer("ink"), layer("accent")])}`;
  });
  return `{\n${lines.join(",\n")}\n}\n`;
}
