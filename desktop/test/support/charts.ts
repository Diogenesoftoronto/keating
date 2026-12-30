/**
 * What the web app's Mermaid reads out of a concept map, in the words of the
 * Rust app. Mermaid asks DOMPurify to clean every label, and that needs a web
 * page, so it gets a stand-in here. No recorded label has another tag than `<br>`.
 */
import DOMPurify from "../../../web/node_modules/dompurify/dist/purify.es.mjs";
Object.assign(DOMPurify, { isSupported: true, addHook: () => {}, sanitize: String });
const { default: mermaid } = await import("../../../web/node_modules/mermaid/dist/mermaid.core.mjs");
mermaid.initialize({ startOnLoad: false, securityLevel: "strict" });

interface Node { id: string; label?: string | string[]; description?: string[]; shape?: string; isGroup: boolean; parentId?: string; dir?: string }
interface Edge { start: string; end: string; label?: string; arrowTypeStart?: string; arrowTypeEnd?: string; pattern?: string; thickness?: string; minlen?: number }

const shapes: Record<string, string> = {
  square: "Box", rect: "Box", squareRect: "Box", rectWithTitle: "Box", odd: "Box", rect_left_inv_arrow: "Box", subroutine: "Box",
  round: "Round", roundedRect: "Round", rounded: "Round", cloud: "Round", bang: "Round", stadium: "Pill", ellipse: "Pill",
  circle: "Circle", doublecircle: "Circle", mindmapCircle: "Circle", diamond: "Diamond", choice: "Diamond", hexagon: "Hexagon", cylinder: "Cylinder",
  trapezoid: "Slanted", inv_trapezoid: "Slanted", lean_right: "Slanted", lean_left: "Slanted",
  note: "Note", defaultMindmapNode: "Plain", stateStart: "Start", stateEnd: "End", fork: "Bar", join: "Bar",
};
const nameless = ["Start", "End", "Bar"];
const tips: Record<string, string> = { arrow_point: "Arrow", arrow_barb: "Arrow", arrow_cross: "Cross", arrow_circle: "Circle" };
const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"" };
const directions: Record<string, string> = { TB: "Down", TD: "Down", BT: "Up", LR: "Right", RL: "Left" };

/** A label as a web page shows it. Mermaid hides entities until it draws. */
const lines = (label: string) => label
  .replace(/ﬂ°°/gu, "&#").replace(/ﬂ°/gu, "&").replace(/¶ß/gu, ";").replace(/<br\s*\/?>/gu, "\n")
  .replace(/&(?:#(\d+)|(\w+));/gu, (whole, code, name) => code ? String.fromCodePoint(Number(code)) : entities[name] ?? whole);

/** The items, the arrows and the groups of a map. A group goes by its title, because Mermaid keeps groups in another order. */
export async function charted(source: string) {
  const diagram: any = await mermaid.mermaidAPI.getDiagramFromText(source).catch(() => null);
  if (!diagram?.db.getData) return null;
  const { nodes, edges, direction } = diagram.db.getData() as { nodes: Node[]; edges: Edge[]; direction?: string };
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const title = (node: Node) => lines([node.label ?? ""].flat().concat(node.description ?? []).join("\n"));
  const around = (node: Node): string[] => {
    // Mermaid leaves a note outside the group of its state, and names it after the state.
    if (node.shape === "note") return around(byId.get(node.id.split("----")[0]!)!);
    const parent = byId.get(node.parentId ?? "");
    return parent ? [title(parent), ...around(parent)] : [];
  };
  const items = nodes.filter((node) => !node.isGroup);
  const end = (id: string) => { const node = byId.get(id)!; return node.isGroup ? title(node) : items.indexOf(node); };
  const shape = (node: Node) => shapes[node.shape ?? "rect"] ?? node.shape;
  return {
    direction: diagram.type === "mindmap" ? "Right" : directions[diagram.db.getDirection?.() ?? direction],
    items: items.map((node) => [nameless.includes(shape(node)) || node.shape === "choice" ? "" : title(node), shape(node), around(node)]),
    arrows: edges.map((edge) => [
      end(edge.start), end(edge.end), lines(edge.label ?? "") || null,
      edge.thickness === "invisible" ? "Hidden" : edge.thickness === "thick" ? "Thick" : edge.pattern === "dotted" || edge.pattern === "dashed" ? "Dotted" : "Plain",
      tips[edge.arrowTypeStart ?? ""] ?? "None", tips[edge.arrowTypeEnd ?? ""] ?? "None", edge.minlen ?? 1,
    ]),
    groups: nodes.filter((node) => node.isGroup && node.shape !== "noteGroup").map((node) => [title(node), around(node), directions[node.dir ?? ""] ?? null]).sort((one, two) => String(one[0]) < String(two[0]) ? -1 : 1),
  };
}
