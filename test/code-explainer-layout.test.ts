import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import type { CodeExplainerFile, CodeExplainerGraph, CodeExplainerMapBox, CodeExplainerMapLevel, CodeExplainerNode } from "../packages/learner-contracts/src/code-explainer.js";
import { EDGE_LABEL_SIZE, layoutFlow, NODE_PADDING, type FlowPlan, type FlowRect } from "../shared/code-explainer/flow-layout.js";
import { flightBetween, planMap, type MapPicture, type MapPlan } from "../shared/code-explainer/map-layout.js";
import { diffRows, placePane, rowsInRanges, windowRows } from "../shared/code-explainer/pane.js";
import { balanceText, revealHidden, splitCharacters, textWidth, wrapText } from "../shared/code-explainer/text.js";
import { buildTree, flattenRows } from "../shared/code-explainer/tree.js";

/** The room a diagram has across a whole scene, and beside a code pane. */
const AREAS = [{ width: 1728, height: 640 }, { width: 760, height: 700 }];

const overlap = (left: FlowRect, right: FlowRect, slack = 0) =>
  left.x + slack < right.x + right.width && right.x + slack < left.x + left.width && left.y + slack < right.y + right.height && right.y + slack < left.y + left.height;

function problemsOf(plan: FlowPlan, area: { width: number; height: number }): string[] {
  const problems: string[] = [];
  const nodes = new Map(plan.nodes.map((node) => [node.id, node]));
  const within = (rect: FlowRect, what: string) => {
    if (rect.x < -0.5 || rect.y < -0.5 || (rect.x + rect.width) * plan.scale > area.width + 0.5 || (rect.y + rect.height) * plan.scale > area.height + 0.5) problems.push(`${what} leaves the picture`);
  };
  plan.nodes.forEach((node, index) => {
    within(node, node.id);
    for (const other of plan.nodes.slice(index + 1)) if (overlap(node, other)) problems.push(`${node.id} lies on ${other.id}`);
    for (const line of node.label) if (textWidth(line, "code", plan.size) > node.width - NODE_PADDING * 2 + 0.5) problems.push(`${node.id} is wider than its box`);
  });
  const labels = plan.edges.flatMap((edge) => edge.label ? [{ ...edge.label, id: edge.id }] : []);
  labels.forEach((label, index) => {
    within(label, `the label of ${label.id}`);
    for (const node of plan.nodes) if (overlap(label, node, 1)) problems.push(`the label of ${label.id} covers ${node.id}`);
    for (const other of labels.slice(index + 1)) if (overlap(label, other, 1)) problems.push(`the labels of ${label.id} and ${other.id} meet`);
    for (const line of label.lines) if (textWidth(line, "code", EDGE_LABEL_SIZE) > label.width) problems.push(`the label of ${label.id} is wider than its box`);
  });
  for (const edge of plan.edges) {
    const [from, to] = [nodes.get(edge.from)!, nodes.get(edge.to)!];
    const touches = (node: FlowRect, point: { x: number; y: number }) => point.x > node.x - 1 && point.x < node.x + node.width + 1 && point.y > node.y - 1 && point.y < node.y + node.height + 1;
    if (!touches(from, edge.trace[0]!)) problems.push(`${edge.id} does not start at ${edge.from}`);
    if (!touches(to, edge.tip)) problems.push(`${edge.id} does not reach ${edge.to}`);
    for (const node of plan.nodes) {
      if (node === from || node === to) continue;
      const inside = { x: node.x + 4, y: node.y + 4, width: node.width - 8, height: node.height - 8 };
      if (edge.trace.some((point) => touches(inside, point))) problems.push(`${edge.id} runs through ${node.id}`);
    }
  }
  return problems;
}

describe("a flow diagram", () => {
  const word = fc.constantFrom("load", "read the file", "Check every path", "projectRoot", "KEATING_WEB_PROJECT_ROOT", "refuse", "a very long description of one step", "応答を返す", "x".repeat(48));
  const graphs = fc.integer({ min: 1, max: 9 }).chain((count) => fc.record({
    nodes: fc.array(fc.record({ label: word, symbol: fc.option(fc.constantFrom("main", "Store.save", "recoverFromStaleBuild"), { nil: undefined }), path: fc.option(fc.constantFrom("src/main.ts", "server/routes/files.ts", "web/src/keating/stale-build-recovery.ts"), { nil: undefined }) }), { minLength: count, maxLength: count }),
    edges: fc.uniqueArray(fc.record({ from: fc.nat(count - 1), to: fc.nat(count - 1), label: fc.option(fc.constantFrom("calls", "one path at a time", "yes"), { nil: undefined }) }), { maxLength: 12, selector: ({ from, to }) => `${from}-${to}` }),
  })).map(({ nodes, edges }): CodeExplainerGraph => ({
    nodes: nodes.map((node, index) => ({ id: `n${index}`, ...node })),
    edges: edges.filter(({ from, to }) => from !== to).map(({ from, to, label }, index) => ({ id: `e${index}`, from: `n${from}`, to: `n${to}`, ...(label ? { label } : {}) })),
  }));

  test("keeps its nodes apart, its arrows on their nodes and its words in their boxes", () => {
    fc.assert(fc.property(graphs, fc.constantFrom(...AREAS), (graph, area) => {
      const plan = layoutFlow(graph, area);
      expect(problemsOf(plan, area)).toEqual([]);
    }), { numRuns: 150 });
  }, 60_000);

  test("keeps every id, in the order they were given, and lands in the same place again", () => {
    fc.assert(fc.property(graphs, (graph) => {
      const plan = layoutFlow(graph, AREAS[0]!);
      expect(plan.nodes.map((node) => node.id)).toEqual(graph.nodes.map((node) => node.id));
      expect(plan.edges.map(({ id, from, to }) => [id, from, to])).toEqual(graph.edges.map(({ id, from, to }) => [id, from, to]));
      expect(JSON.stringify(layoutFlow(structuredClone(graph), AREAS[0]!))).toBe(JSON.stringify(plan));
    }), { numRuns: 40 });
  }, 30_000);

  test("reads from left to right along a chain, and downwards where there is more height than width", () => {
    const chain: CodeExplainerGraph = { nodes: ["a", "b", "c"].map((id) => ({ id, label: id })), edges: [{ id: "ab", from: "a", to: "b" }, { id: "bc", from: "b", to: "c" }] };
    const [across, down] = [layoutFlow(chain, AREAS[0]!), layoutFlow(chain, { width: 420, height: 700 })];
    expect(across.nodes.map((node) => node.x)).toEqual([...across.nodes.map((node) => node.x)].sort((left, right) => left - right));
    expect(new Set(across.nodes.map((node) => node.y)).size).toBe(1);
    expect(down.nodes.map((node) => node.y)).toEqual([...down.nodes.map((node) => node.y)].sort((left, right) => left - right));
    expect(across.edges.map((edge) => edge.angle)).toEqual([0, 0]);
    expect(down.edges.map((edge) => edge.angle)).toEqual([90, 90]);
  });

  test("makes room for whole names, and drops folders before letters", () => {
    const chain = (...nodes: Array<Omit<CodeExplainerNode, "id">>): CodeExplainerGraph => ({
      nodes: nodes.map((node, index) => ({ id: `n${index}`, ...node })), edges: nodes.slice(1).map((_, index) => ({ id: `e${index}`, from: `n${index}`, to: `n${index + 1}` })),
    });
    const [recovery, files] = [{ label: "notice", path: "web/src/keating/stale-build-recovery.ts" }, { label: "project-files/[...path].ts", path: "web/server/api/project-files/[...path].ts" }];
    const details = (graph: CodeExplainerGraph, area: { width: number; height: number }) => {
      const plan = layoutFlow(graph, area);
      expect(problemsOf(plan, area)).toEqual([]);
      return plan.nodes.map((node) => node.detail);
    };
    const three = chain(recovery, { label: "ask", symbol: "hasOpenWork" }, { label: "main()", symbol: "main", path: "src/cli/main.ts" });
    expect(details(three, AREAS[0]!)).toEqual(["…/stale-build-recovery.ts", "hasOpenWork", "src/cli/main.ts"]);
    // Under the name of a file, its folders say more than the name again.
    expect(details(chain(files, recovery), { width: 260, height: 700 })).toEqual([expect.stringMatching(/^…\/.*api\/$/), expect.stringMatching(/^….+\.ts$/)]);
    // A row of four has no room for such names, so it folds.
    expect(details(chain(recovery, recovery, recovery, recovery), AREAS[0]!)).toEqual(Array(4).fill("…/stale-build-recovery.ts"));
    // One name too long for any box is no reason to break the others.
    expect(layoutFlow(chain({ label: "read_project_file" }, { label: "x".repeat(40) }), AREAS[0]!).nodes[0]!.label).toEqual(["read_project_file"]);
  });
});

describe("a map", () => {
  const VIEWS = [{ width: 1722, height: 686 }, { width: 1722, height: 578 }];
  const label = fc.constantFrom("web", "src/main/java/com/acme/serve", "stale-build-recovery.ts", "9 other files", "live-*", "ReallyLongComponentNameWithoutBreaks.stories.tsx", "設定を読みます", "_", "KEATING_WEB_PROJECT_ROOT", "x".repeat(48));
  const purpose = fc.option(fc.constantFrom("Reads the settings.", "Holds `components`, `keating` and 11 more.", "Defines `getBrowserModelRegistryWithEverythingInIt` and 3 more.", "word ".repeat(28).trim()), { nil: undefined });
  const box = fc.record({ label, purpose, lines: fc.option(fc.integer({ min: 0, max: 200_000 }), { nil: undefined }) });
  const flat = fc.record({ rows: fc.array(fc.array(box, { minLength: 1, maxLength: 6 }), { minLength: 1, maxLength: 5 }), links: fc.array(fc.tuple(fc.nat(99), fc.nat(99)), { maxLength: 30 }), open: fc.nat(99) });
  /** Levels inside each other, each in one box of the one around it, with no more boxes than the contract lets through. */
  const maps = fc.array(flat, { minLength: 1, maxLength: 4 }).map((levels) => levels.reduceRight<CodeExplainerMapLevel | undefined>((inside, { rows, links, open }, depth) => {
    const ids = rows.flat().slice(0, 16).map((_, index) => `${depth}.${index}`);
    let next = 0;
    return {
      rows: rows.map((row) => row.flatMap(({ purpose: says, lines, ...own }): CodeExplainerMapBox[] => {
        const index = next++;
        return index < ids.length ? [{ id: ids[index]!, ...own, ...(says ? { purpose: says } : {}), ...(lines === undefined ? {} : { lines }), ...(inside && index === open % ids.length ? { inside } : {}) }] : [];
      })).filter((row) => row.length),
      links: links.map(([from, to]) => ({ from: ids[from % ids.length]!, to: ids[to % ids.length]! })).filter((link) => link.from !== link.to),
    };
  }, undefined)!);

  const shown = ({ x, y, scale }: MapPicture, rect: FlowRect): FlowRect => ({ x: x + rect.x * scale, y: y + rect.y * scale, width: rect.width * scale, height: rect.height * scale });
  const holds = (outer: FlowRect, inner: FlowRect, slack = 0.6) =>
    inner.x >= outer.x - slack && inner.y >= outer.y - slack && inner.x + inner.width <= outer.x + outer.width + slack && inner.y + inner.height <= outer.y + outer.height + slack;

  /** Points along a line: where it starts, where each stretch of it ends, and seven on every bend. */
  function pointsOn(d: string): Array<{ x: number; y: number }> {
    const points: Array<{ x: number; y: number }> = [];
    for (const [, command, given] of d.matchAll(/([MCHV])([^MCHV]*)/g)) {
      const numbers = given!.trim().split(/\s+/).map(Number);
      const here = points.at(-1)!;
      if (command === "M") points.push({ x: numbers[0]!, y: numbers[1]! });
      else if (command === "H") points.push({ x: numbers[0]!, y: here.y });
      else if (command === "V") points.push({ x: here.x, y: numbers[0]! });
      else for (let part = 1; part <= 8; part++) {
        const [far, near] = [part / 8, 1 - part / 8];
        const on = (from: number, axis: 0 | 1) => near ** 3 * from + 3 * near ** 2 * far * numbers[axis]! + 3 * near * far ** 2 * numbers[axis + 2]! + far ** 3 * numbers[axis + 4]!;
        points.push({ x: on(here.x, 0), y: on(here.y, 1) });
      }
    }
    return points;
  }

  function problemsOfLevel(plan: MapPlan, view: { width: number; height: number }): string[] {
    const problems: string[] = [];
    for (const { from, to, d } of plan.lines) {
      if (!pointsOn(d).every((point) => holds({ x: 0, y: 0, ...view }, shown(plan.place, { ...point, width: 0, height: 0 }), -2))) problems.push(`the line from ${from} to ${to} leaves the view`);
    }
    plan.boxes.forEach((own, index) => {
      if (!holds({ x: 0, y: 0, ...view }, shown(plan.place, own))) problems.push(`${own.id} leaves the view`);
      for (const other of plan.boxes.slice(index + 1)) if (overlap(own, other)) problems.push(`${own.id} lies on ${other.id}`);
      const { type } = plan;
      const words: FlowRect = {
        ...own.words, height: own.name.length * type.nameLine + own.purpose.length * type.purposeLine,
        width: Math.max(...own.name.map((line) => textWidth(line, "code", type.name)), ...own.purpose.map((line) => textWidth(line, "code", type.purpose))),
      };
      if (!own.name.join("").trim()) problems.push(`${own.id} has no name`);
      if (!holds(own, words)) problems.push(`the words of ${own.id} leave its box`);
      const inside = plan.inside.find((level) => level.id === own.id);
      if (!inside) return;
      const picture = shown(inside.picture, { x: 0, y: 0, ...view });
      if (!holds(own, picture)) problems.push(`the picture in ${own.id} leaves its box`);
      if (overlap(words, picture, 0.6)) problems.push(`the picture in ${own.id} covers its words`);
      if (picture.width * plan.place.scale < 40) problems.push(`the picture in ${own.id} is too small to see`);
    });
    return problems;
  }

  test("keeps every box and every line in view, the words of a box inside it, and the drawing of what it holds beside them", () => {
    fc.assert(fc.property(maps, fc.constantFrom(...VIEWS), (whole, view) => {
      const plans = planMap(whole, "keating", view);
      for (const plan of plans.values()) expect(problemsOfLevel(plan, view)).toEqual([]);
      expect(JSON.stringify([...planMap(structuredClone(whole), "keating", view)])).toBe(JSON.stringify([...plans]));
    }), { numRuns: 120 });
  }, 60_000);

  test("a small drawing is the level it opens, exactly where that level is drawn", () => {
    fc.assert(fc.property(maps, (whole) => {
      const plans = planMap(whole, "keating", VIEWS[0]!);
      for (const plan of plans.values()) for (const { id, picture } of plan.inside) {
        const { outer, trail } = plans.get(id)!;
        expect(outer!.id).toBe(plan.id);
        expect(trail).toHaveLength(plan.trail.length + 1);
        const full = shown(plan.place, shown(picture, { x: 0, y: 0, ...VIEWS[0]! }));
        const drawn = shown(outer!.picture, { x: 0, y: 0, ...VIEWS[0]! });
        for (const key of ["x", "y", "width", "height"] as const) expect(drawn[key]).toBeCloseTo(full[key], 6);
      }
    }), { numRuns: 60 });
  }, 30_000);

  test("a flight leaves what it has to, takes the shortest way in, and is over in the time it has", () => {
    const leaf = (id: string): CodeExplainerMapLevel => ({ rows: [[{ id: `${id}.1`, label: "a" }, { id: `${id}.2`, label: "b" }]] });
    const whole: CodeExplainerMapLevel = { rows: [[{ id: "web", label: "web", inside: { rows: [[{ id: "src", label: "src", inside: leaf("src") }, { id: "test", label: "test", inside: leaf("test") }]] } }, { id: "cli", label: "cli", inside: leaf("cli") }]] };
    const plans = planMap(whole, "keating", VIEWS[0]!);
    const way = (from: string, to: string, room = 9) => flightBetween(plans, from, to, room);
    const names = (hops: ReturnType<typeof way>) => hops.map((hop) => `${hop.inward ? "into" : "out of"} ${hop.inner}`);
    expect(names(way("", "src"))).toEqual(["into web", "into src"]);
    expect(names(way("src", "test"))).toEqual(["out of src", "into test"]);
    expect(names(way("test", "cli"))).toEqual(["out of test", "out of web", "into cli"]);
    expect(names(way("src", ""))).toEqual(["out of src", "out of web"]);
    expect(way("src", "src")).toEqual([]);
    for (const room of [9, 1.1]) {
      const hops = way("", "src", room);
      // One stretch starts where the last one ended.
      hops.slice(1).forEach((hop, index) => expect(hop.at).toBeCloseTo(hops[index]!.at + hops[index]!.duration, 9));
      expect(hops.at(-1)!.at + hops.at(-1)!.duration).toBeLessThanOrEqual(room + 1e-9);
    }
  });
});

describe("text", () => {
  const texts = fc.oneof(fc.string({ maxLength: 120, unit: "grapheme" }), fc.array(fc.constantFrom("KEATING_WEB_PROJECT_ROOT", "the", "server/routes/api/keating/web-runtime.get.ts", "👩‍👩‍👧‍👦", "e\u0301clair", "設定を読みます", "x".repeat(90), "a"), { maxLength: 16 }).map((words) => words.join(" ")));

  test("loses nothing when it wraps, and no line is wider than its column", () => {
    fc.assert(fc.property(texts, fc.integer({ min: 20, max: 700 }), fc.constantFrom("code", "display"), (text, width, font) => {
      for (const wrap of [wrapText, balanceText]) {
        const lines = wrap(text, font as "code", 30, width);
        expect(lines.join("").replace(/\s+/g, "")).toBe(text.replace(/\s+/g, ""));
        for (const line of lines) expect(textWidth(line, font as "code", 30) <= width || splitCharacters(line).length === 1).toBe(true);
      }
      expect(balanceText(text, font as "code", 30, width)).toHaveLength(wrapText(text, font as "code", 30, width).length);
    }), { numRuns: 300 });
  });

  test("never cuts a letter from its accent, or a family from itself", () => {
    expect(splitCharacters("e\u0301👩‍👩‍👧‍👦👍🏽x")).toEqual(["e\u0301", "👩‍👩‍👧‍👦", "👍🏽", "x"]);
  });

  test("shows characters that hide or reorder what is around them", () => {
    expect(revealHidden("a\u202eb\u200bc\u0000")).toBe("a\ufffdb\ufffdc\ufffd");
    expect(revealHidden("tab\tand line\n")).toBe("tab\tand line\n");
  });
});

describe("a code pane", () => {
  const numbered = (first: number, last: number) => Array.from({ length: last - first + 1 }, (_, index) => `  const line${first + index} = ${first + index};`).join("\n");
  const file = (more: Partial<CodeExplainerFile> & { source: string }): CodeExplainerFile => ({ path: "src/a.ts", language: "typescript", ...more });
  const textOf = (html: string) => html.replace(/<[^>]+>/g, "");

  test("numbers its lines as the file does, from an excerpt too, and lights the rows a range names", () => {
    const files = [file({ source: numbered(101, 140), startLine: 101 }), file({ source: numbered(1, 20) })];
    const rows = windowRows(files, { path: "src/a.ts", startLine: 110, endLine: 125 });
    expect(rows.map((row) => row.line)).toEqual(Array.from({ length: 16 }, (_, index) => 110 + index));
    const pane = placePane(rows, { width: 1300, height: 700 }, false);
    expect(textOf(pane.rows[0]!.html)).toBe("const line110 = 110;");
    const lit = rowsInRanges(pane.rows, [{ startLine: 112, endLine: 113 }, { startLine: 125, endLine: 140 }]);
    expect(lit.map((row) => pane.rows[row]!.line)).toEqual([112, 113, 125]);
  });

  test("shows a change once: what stayed, what went and what came, each side with its own numbers", () => {
    const files = [
      file({ source: "one();\ntwo();\nthree();\nfour();", startLine: 11, revision: "before" }),
      file({ source: "zero();\none();\nTWO();\nthree();\nfour();", startLine: 20 }),
    ];
    const rows = diffRows(files, { before: { path: "src/a.ts", startLine: 11, endLine: 14 }, after: { path: "src/a.ts", startLine: 20, endLine: 24 } });
    const shown = rows.map(({ side, line, oldLine, tokens }) => [side, line, oldLine, tokens.map((token) => token.text).join("")]);
    expect(shown).toEqual([["added", 20, undefined, "zero();"], ["context", 21, 11, "one();"], ["removed", 12, undefined, "two();"], ["added", 22, undefined, "TWO();"], ["context", 23, 13, "three();"], ["context", 24, 14, "four();"]]);
    const pane = placePane(rows, { width: 1300, height: 700 }, true);
    expect(rowsInRanges(pane.rows, [{ startLine: 12, endLine: 13 }], "before")).toEqual([2, 4]);
    expect(rowsInRanges(pane.rows, [{ startLine: 22, endLine: 23 }], "after")).toEqual([3, 4]);
  });

  test("breaks a long line instead of cutting it off, unless nobody would read it to its end", () => {
    const call = (count: number) => `call(${Array.from({ length: count }, (_, index) => `argument${index}`).join(", ")});`;
    const at = (line: string) => placePane(windowRows([file({ source: `short();\n${line}` })], { path: "src/a.ts", startLine: 1, endLine: 2 }), { width: 900, height: 700 }, false);
    const pane = at(call(12));
    expect(pane.wrapped).toBe(1);
    expect(pane.rows[1]!.height).toBeGreaterThan(pane.lineHeight * 2);
    expect(textOf(pane.rows[1]!.html).replace(/\s/g, "")).toBe(call(12).replace(/\s/g, ""));
    expect(pane.height).toBe(pane.rows.reduce((sum, row) => sum + row.height, 0));
    expect(textOf(at(call(300)).rows[1]!.html)).toEndWith("…");
  });
});

describe("a file tree", () => {
  const paths = fc.uniqueArray(fc.array(fc.constantFrom("src", "server", "api", "cli", "web", "a", "b", "main.ts", "index.ts", "x y.md", "設定.ts"), { minLength: 1, maxLength: 5 }).map((names) => names.join("/")), { minLength: 1, maxLength: 60 })
    // A path is a file or a folder, never both.
    .map((found) => found.filter((path) => !found.some((other) => other.startsWith(`${path}/`))));

  test("shows what a scene talks about, keeps to its height, and says how many files it left out", () => {
    fc.assert(fc.property(paths, fc.nat(59), fc.integer({ min: 12, max: 24 }), (all, pick, maximumRows) => {
      const focus = [all[pick % all.length]!];
      const rows = flattenRows(buildTree(all, focus, { maximumRows }));
      expect(rows.length).toBeLessThanOrEqual(maximumRows);
      expect(rows.map((row) => row.path)).toContain(focus[0]!);
      const listed = rows.filter((row) => row.kind !== "more").map((row) => row.path);
      expect(new Set(listed).size).toBe(listed.length);
      for (const row of rows) if (row.kind === "file") expect(all).toContain(row.path);
    }), { numRuns: 200 });
  });

  test("lists what changed before what only stands beside it", () => {
    const beside = Array.from({ length: 30 }, (_, index) => `src/aa${index}.ts`);
    const rows = flattenRows(buildTree([...beside, "src/zz.ts", "src/main.ts"], ["src/main.ts"], { maximumRows: 8, changes: new Map([["src/zz.ts", "changed"]]) }));
    expect(rows.map((row) => row.path)).toContain("src/zz.ts");
    expect(rows.length).toBeLessThanOrEqual(8);
  });
});
