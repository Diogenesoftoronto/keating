import { describe, expect, test } from "bun:test";
import { arrange, atlasPlate, buildAtlas, linkKey, plateCaption, type Atlas, type AtlasLink } from "../shared/codebase/atlas.js";
import { layoutPlate, PLATE_SPACE, trackBetween, type PlateSpace } from "../shared/codebase/atlas-layout.js";
import { seededRandom } from "../shared/codebase/hash.js";
import type { AnalysedCategory, CodebaseIndex, IndexedFile, IndexedSymbol } from "../shared/codebase/types.js";

interface Sketch {
  lines?: number;
  category?: AnalysedCategory;
  /** Paths this file uses, with the names it takes. */
  uses?: Record<string, string[]>;
  external?: string[];
  summary?: string;
  symbols?: IndexedSymbol[];
  rank?: number;
}

/** An index holding only what the atlas reads. */
function indexOf(sketches: Record<string, Sketch>, extra: Partial<CodebaseIndex> = {}): CodebaseIndex {
  const paths = Object.keys(sketches).sort((a, b) => (a < b ? -1 : 1));
  const files = paths.map((path): IndexedFile => {
    const { lines = 40, category = "source", uses = {}, external, summary, symbols = [], rank = 1000 } = sketches[path]!;
    return {
      path, category, language: "typescript", size: lines * 30, lines, code: lines, comments: 0, complexity: 1, hash: "0".repeat(16), module: 0, rank, layer: 0, symbols,
      imports: Object.entries(uses).map(([to, names], at) => ({ to: paths.indexOf(to), line: at + 1, names })),
      ...(external ? { external } : {}), ...(summary ? { summary } : {}),
    };
  });
  return {
    schemaVersion: 1, analyser: 1, repo: { kind: "memory", owner: "acme", name: "serve", sha: "1".repeat(40), subpath: "", committedAt: null },
    limits: { maxFiles: 1, maxFileBytes: 1, maxTotalBytes: 1, maxIndexBytes: 1 },
    stats: { listedFiles: files.length, listedBytes: 0, analysedFiles: files.length, analysedBytes: 0, lines: 0, symbols: 0, edges: 0, cycles: 0, languages: [] },
    readme: { path: "README.md", title: "Serve", summary: "Serves files." }, license: null, packages: [], files, skipped: [], modules: [], entryPoints: [], hotPaths: [], cycles: [], dependencies: [],
    ...extra,
  };
}

/** A repository nobody wrote: folders of uneven size and depth, tests and settings among the code, circles and all. */
function madeUp(seed: string): CodebaseIndex {
  const random = seededRandom(seed);
  const pick = (most: number) => Math.floor(random() * most);
  const parts = ["api", "core", "live", "ui", "store", "util", "auth", "sync"];
  const folders = [""];
  for (let count = 3 + pick(14); count > 0; count -= 1) folders.push([folders[pick(folders.length)], parts[pick(parts.length)]].filter(Boolean).join("/"));
  const paths = new Set<string>();
  for (let count = 5 + pick(120); count > 0; count -= 1) {
    const kind = pick(10);
    const name = `${parts[pick(parts.length)]}${pick(3) ? `-${parts[pick(parts.length)]}` : ""}${pick(40)}`;
    paths.add([folders[pick(folders.length)], kind === 0 ? `${name}.test.ts` : kind === 1 ? `${name}.md` : `${name}.ts`].filter(Boolean).join("/"));
  }
  const all = [...paths];
  return indexOf(Object.fromEntries(all.map((path) => [path, {
    lines: 1 + pick(900), rank: pick(9000), category: path.endsWith(".md") ? "docs" as const : path.includes(".test.") ? "test" as const : "source" as const,
    uses: path.endsWith(".md") ? {} : Object.fromEntries(Array.from({ length: pick(6) }, () => all[pick(all.length)]!).filter((to) => to !== path).map((to) => [to, [`take${pick(9)}`]])),
    external: pick(3) ? [] : ["zod"],
  }])), { entryPoints: [{ file: pick(all.length), kind: "bin", name: "serve", reason: "" }] });
}

const REPOSITORIES = Array.from({ length: 40 }, (_, at) => madeUp(`repository ${at}`));
const plates = (atlas: Atlas) => [...atlas.nodes.values()].filter((node) => node.children.length).map((node) => atlasPlate(atlas, node.id));
const edgesOf = (index: CodebaseIndex) => index.files.reduce((sum, file) => sum + file.imports.length, 0);

describe("the boxes", () => {
  test("every file has one place, and each box holds exactly what its boxes hold", () => {
    for (const index of REPOSITORIES) {
      const atlas = buildAtlas(index);
      const files = [...atlas.nodes.values()].filter((node) => node.kind === "file");
      expect(files.map((node) => node.path).sort()).toEqual(index.files.map((file) => file.path).sort());
      for (const node of atlas.nodes.values()) {
        if (!node.children.length) continue;
        const inside = node.children.map((id) => atlas.nodes.get(id)!);
        if (index.files.length > 1) expect(inside.length).toBeGreaterThan(1);
        for (const child of inside) if (child.kind !== "group") expect(`/${child.path}`.endsWith(`/${child.name}`)).toBe(true);
        expect(inside.every((child) => child.parent === node.id)).toBe(true);
        expect(inside.flatMap((child) => child.files).sort((a, b) => a - b)).toEqual(node.files);
        expect(inside.reduce((sum, child) => sum + child.lines, 0)).toBe(node.lines);
      }
      index.files.forEach((file, position) => {
        expect(atlas.chains[position]![0]).toBe("");
        expect(atlas.chains[position]!.at(-1)).toBe(file.path);
        expect(atlas.locate(file.path).path).toBe(file.path);
      });
    }
  });

  test("the same repository always gives the same picture", () => {
    for (const index of REPOSITORIES.slice(0, 10)) {
      const [one, two] = [buildAtlas(index), buildAtlas(structuredClone(index))];
      expect([...one.nodes]).toEqual([...two.nodes]);
      expect(plates(one).map((plate) => layoutPlate(plate))).toEqual(plates(two).map((plate) => layoutPlate(plate)));
    }
  });

  test("no level holds a single box of code, however deep the folders go", () => {
    const atlas = buildAtlas(indexOf({
      "src/main/java/com/acme/serve/Server.java": {}, "src/main/java/com/acme/serve/Router.java": {}, "src/main/java/com/acme/serve/http/Request.java": {}, "src/main/java/com/acme/serve/http/Reply.java": {}, "pom.xml": { category: "config" },
    }));
    expect(atlasPlate(atlas, "").rows.flat().map((node) => node.name).sort()).toEqual(["Router.java", "Server.java", "http"]);
    expect(atlas.locate("src/main/java").id).toBe("");
    expect(atlas.locate("src/main/java/com/acme/serve/http").name).toBe("http");
    expect(atlas.locate("src/main/java/com/acme/serve/http/Missing.java").name).toBe("http");
    expect(atlas.locate("nowhere/at/all").id).toBe("");
  });

  test("settings beside a lone source folder keep their whole names", () => {
    const atlas = buildAtlas(indexOf({
      "packages/kit/src/a.ts": {}, "packages/kit/src/b.ts": {}, "packages/kit/package.json": { category: "config" }, "packages/kit/assets/logo.md": { category: "docs" }, "packages/kit/assets/more.md": { category: "docs" }, "packages/app/main.ts": {}, "packages/app/view.ts": {},
    }, { packages: [{ path: "packages/kit/package.json", kind: "npm", name: "kit", description: null }] }));
    const plate = atlasPlate(atlas, "packages/kit");
    expect(plate.rows.flat().map((node) => node.name).sort()).toEqual(["a.ts", "b.ts"]);
    expect(plate.around.map((node) => node.name).sort()).toEqual(["assets", "package.json"]);
  });

  test("a folder of settings for a tool is not drawn among the code, even where these are scripts", () => {
    const plate = atlasPlate(buildAtlas(indexOf({ ".tool/start.ts": {}, ".tool/hooks.ts": {}, "src/a.ts": {}, "src/b.ts": {}, "lib/a.ts": {}, "lib/b.ts": {} })), "");
    expect(plate.rows.flat().map((node) => node.name).sort()).toEqual(["lib", "src"]);
    expect(plate.around.map((node) => node.name)).toEqual([".tool"]);
  });

  test("a folder around a single file is that file", () => {
    const atlas = buildAtlas(indexOf({ "src/config/env/load.ts": {}, "src/server.ts": {}, "src/cli/main.ts": {}, "src/cli/args.ts": {} }, {
      modules: [{ path: "src/config", name: "config", kind: "source", purpose: "Reads the settings.", purposeSource: "doc-comment", files: 1, lines: 40, languages: [], dependsOn: [], layer: 0, keyFiles: [] }],
    }));
    expect(atlasPlate(atlas, "").rows.flat().map((node) => node.name).sort()).toEqual(["cli", "config/env/load.ts", "server.ts"]);
    expect(atlas.locate("src/config")).toMatchObject({ kind: "file", path: "src/config/env/load.ts", purpose: "Reads the settings." });
    expect(atlas.locate("src/config/env").id).toBe("src/config/env/load.ts");
  });

  test("a crowded folder is sorted into families by first name, with the least important files last", () => {
    const names = [...["models", "session", "voice", "audio"].map((name) => `live-${name}`), ...["Panel", "Header", "Input"].map((name) => `Chat${name}`), ...Array.from({ length: 16 }, (_, at) => `part${String.fromCharCode(97 + at)}`)];
    const atlas = buildAtlas(indexOf(Object.fromEntries(names.map((name, at) => [`src/${name}.ts`, { rank: 9000 - at * 100 }]))));
    const plate = atlasPlate(atlas, "");
    const ids = plate.rows.flat().map((node) => node.id);
    expect(ids).toContain("live-*");
    expect(ids).toContain("Chat*");
    expect(ids).toHaveLength(12);
    expect(plate.rest).toMatchObject({ id: "~rest", name: "6 more files" });
    expect(atlasPlate(atlas, "live-*").rows.flat().map((node) => node.name).sort()).toEqual(["live-audio.ts", "live-models.ts", "live-session.ts", "live-voice.ts"]);
    expect(atlas.locate("src/live-voice.ts").parent).toBe("live-*");
  });

  test("a box says what it is for in the repository's own words, and otherwise what it holds", () => {
    const symbol: IndexedSymbol = { name: "route", kind: "function", line: 1, endLine: 4, exported: true };
    const index = indexOf({
      "api/a.ts": { summary: "Answers requests." }, "api/b.ts": { symbols: [symbol] }, "core/a.ts": {}, "core/b.ts": {}, "lib/x.ts": {}, "lib/y.ts": {}, "lib/package.json": { category: "config" },
    }, { packages: [{ path: "lib/package.json", kind: "npm", name: "@acme/lib", description: "Shared helpers." }], modules: [{ path: "api", name: "api", kind: "source", purpose: "The HTTP interface.", purposeSource: "doc-comment", files: 2, lines: 80, languages: [], dependsOn: [], layer: 0, keyFiles: [] }] });
    const atlas = buildAtlas(index);
    const said = (id: string) => atlas.nodes.get(id)!.purpose;
    expect(said("")).toBe("Serves files.");
    expect(said("api")).toBe("The HTTP interface.");
    expect(said("api/a.ts")).toBe("Answers requests.");
    expect(said("api/b.ts")).toBe("Defines `route`.");
    expect(said("core")).toBe("Holds `a.ts` and `b.ts`.");
    expect(atlas.nodes.get("lib")).toMatchObject({ kind: "package", purpose: "Shared helpers." });
  });
});

describe("the links", () => {
  test("every dependency in the code shows on exactly one level", () => {
    for (const index of REPOSITORIES) {
      const levels = plates(buildAtlas(index));
      const shown = levels.reduce((sum, plate) => sum + [...plate.links, ...plate.asides].reduce((count, link) => count + link.count, 0), 0);
      expect(shown).toBe(edgesOf(index));
    }
  });

  test("what a level uses elsewhere is what the levels above it count", () => {
    for (const index of REPOSITORIES.slice(0, 15)) {
      const atlas = buildAtlas(index);
      for (const plate of plates(atlas)) {
        const inside = new Set(plate.node.files);
        const outward = plate.node.files.reduce((sum, file) => sum + index.files[file]!.imports.filter((edge) => !inside.has(edge.to)).length, 0);
        const inward = index.files.reduce((sum, file, at) => sum + (inside.has(at) ? 0 : file.imports.filter((edge) => inside.has(edge.to)).length), 0);
        expect(plate.uses.reduce((sum, other) => sum + other.count, 0)).toBe(outward);
        expect(plate.usedBy.reduce((sum, other) => sum + other.count, 0)).toBe(inward);
        for (const { node } of [...plate.uses, ...plate.usedBy]) expect([...plate.trail, plate.node]).not.toContain(node);
      }
    }
  });

  test("each link can be traced to the lines that make it true", () => {
    const atlas = buildAtlas(indexOf({
      "src/cli/main.ts": { uses: { "src/core/load.ts": ["load", "Config"], "src/core/save.ts": ["save"] } }, "src/cli/args.ts": { uses: { "src/core/load.ts": ["load"] } }, "src/core/load.ts": {}, "src/core/save.ts": {},
    }));
    expect(atlasPlate(atlas, "").links).toEqual([{
      from: "src/cli", to: "src/core", count: 3, names: ["load", "Config", "save"],
      proofs: [
        { from: "src/cli/args.ts", line: 1, to: "src/core/load.ts", names: ["load"] },
        { from: "src/cli/main.ts", line: 1, to: "src/core/load.ts", names: ["load", "Config"] },
        { from: "src/cli/main.ts", line: 2, to: "src/core/save.ts", names: ["save"] },
      ],
    }]);
  });

  test("rows point down except where a circle is cut", () => {
    for (const index of REPOSITORIES) for (const plate of plates(buildAtlas(index))) {
      if (plate.rows.length < 2) continue;
      const row = new Map(plate.rows.flatMap((nodes, at) => nodes.map((node) => [node.id, at] as const)));
      for (const link of plate.links) {
        if (plate.upward.has(linkKey(link))) expect(row.get(link.from)! >= row.get(link.to)!).toBe(true);
        else expect(row.get(link.from)! < row.get(link.to)!).toBe(true);
      }
    }
  });

  const link = (from: string, to: string, count = 1): AtlasLink => ({ from, to, count, names: [], proofs: [] });
  test("nothing points up when nothing goes in a circle", () => {
    const { rows, upward, implied } = arrange(["c", "b", "a"], [link("a", "b"), link("b", "c"), link("a", "c")]);
    expect(rows).toEqual([["a"], ["b"], ["c"]]);
    expect(upward.size).toBe(0);
    expect([...implied]).toEqual([linkKey({ from: "a", to: "c" })]);
  });

  test("a circle is cut where the fewest lines cross it", () => {
    const { rows, upward } = arrange(["store", "view"], [link("view", "store", 9), link("store", "view", 1)]);
    expect(rows).toEqual([["view"], ["store"]]);
    expect([...upward]).toEqual([linkKey({ from: "store", to: "view" })]);
  });
});

describe("the drawing", () => {
  const spaces: PlateSpace[] = [PLATE_SPACE, { ...PLATE_SPACE, width: 1400, height: 760 }, { ...PLATE_SPACE, width: 340, height: 560, boxMin: 140 }];
  test("boxes stay inside the page and never touch each other", () => {
    for (const index of REPOSITORIES) for (const plate of plates(buildAtlas(index))) for (const space of spaces) {
      const { width, height, boxes } = layoutPlate(plate, space);
      expect(boxes.map((box) => box.id).sort()).toEqual(plate.rows.flat().map((node) => node.id).sort());
      expect(height).toBeGreaterThanOrEqual(space.height);
      boxes.forEach((box, at) => {
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(width + 0.2);
        expect(box.y).toBeGreaterThanOrEqual(0);
        expect(box.y + box.height).toBeLessThanOrEqual(height + 0.2);
        for (const part of [box.inner, box.words]) {
          expect(part.width).toBeGreaterThan(20);
          expect(part.x).toBeGreaterThanOrEqual(box.x);
          expect(part.x + part.width).toBeLessThanOrEqual(box.x + box.width + 0.2);
          expect(part.y + part.height).toBeLessThanOrEqual(box.y + box.height + 0.2);
        }
        expect(box.beside ? box.words.x + box.words.width < box.inner.x : box.words.y + box.words.height <= box.inner.y).toBe(true);
        for (const other of boxes.slice(at + 1)) {
          expect(box.x + box.width < other.x || other.x + other.width < box.x || box.y + box.height < other.y || other.y + other.height < box.y).toBe(true);
        }
      });
    }
  });

  test("each pair of linked boxes gets one line, which starts and ends on them", () => {
    for (const index of REPOSITORIES.slice(0, 20)) for (const plate of plates(buildAtlas(index))) {
      const { boxes, lines } = layoutPlate(plate);
      const at = new Map(boxes.map((box) => [box.id, box]));
      expect(new Set(lines.flatMap((line) => [line.down, line.up].filter((link) => link !== undefined).map(linkKey)))).toEqual(new Set(plate.links.map(linkKey)));
      for (const line of lines) {
        const numbers = line.d.match(/-?\d+(?:\.\d+)?/g)!.map(Number);
        const above = at.get(line.above)!;
        expect(numbers[0]!).toBeGreaterThanOrEqual(above.x - 0.2);
        expect(numbers[0]!).toBeLessThanOrEqual(above.x + above.width + 0.2);
        const below = at.get(line.below)!;
        if (line.d.includes("H")) expect(numbers.at(-1)!).toBeCloseTo(below.x, 0);
        else {
          expect(numbers.at(-2)!).toBeGreaterThanOrEqual(below.x - 0.2);
          expect(numbers.at(-2)!).toBeLessThanOrEqual(below.x + below.width + 0.2);
        }
        expect(line.d).not.toContain("NaN");
      }
    }
  });
});

describe("a track between boxes", () => {
  test("keeps to the gaps: it crosses no box and ends where it should", () => {
    for (const index of REPOSITORIES.slice(0, 20)) for (const plate of plates(buildAtlas(index))) {
      const layout = layoutPlate(plate);
      const stations = layout.boxes.map((box) => ({ x: box.x + box.width - 14, y: box.y }));
      stations.forEach((from, at) => stations.forEach((to, other) => {
        if (at === other) return;
        const numbers = trackBetween(layout, from, to, at + other).match(/-?\d+(?:\.\d+)?/g)!.map(Number);
        const points = Array.from({ length: numbers.length / 2 }, (_, position) => ({ x: numbers[position * 2]!, y: numbers[position * 2 + 1]! }));
        expect(Math.hypot(points[0]!.x - from.x, points[0]!.y - from.y)).toBeLessThan(0.2);
        expect(Math.hypot(points.at(-1)!.x - to.x, points.at(-1)!.y - to.y)).toBeLessThan(0.2);
        points.slice(1).forEach((point, position) => {
          const before = points[position]!;
          for (const box of layout.boxes) {
            const across = Math.max(point.x, before.x) > box.x + 0.2 && Math.min(point.x, before.x) < box.x + box.width - 0.2;
            const down = Math.max(point.y, before.y) > box.y + 0.2 && Math.min(point.y, before.y) < box.y + box.height - 0.2;
            expect(across && down).toBe(false);
          }
        });
      }));
    }
  });
});

describe("the ways in", () => {
  const doorsOf = (...entries: ReadonlyArray<readonly [path: string, name: string]>) => {
    const index = indexOf(Object.fromEntries([...entries.map(([path]) => path), "src/other.rs"].map((path) => [path, {}])));
    index.entryPoints = entries.map(([path, name]) => ({ file: index.files.findIndex((file) => file.path === path), kind: path.endsWith("lib.rs") ? "exports" as const : "main-function" as const, name, reason: "" }));
    return atlasPlate(buildAtlas(index), "").doors.map(({ entry, file }) => [entry.name, file]);
  };

  test("that are called the same are told apart by their files, and no other needs that", () => {
    expect(doorsOf(["src/main.rs", "koan"], ["src/lib.rs", "koan"], ["src/bin/tool.rs", "tool"])).toEqual([["koan", "main.rs"], ["koan", "lib.rs"], ["tool", undefined]]);
    expect(doorsOf(["client/main.py", "main"], ["server/main.py", "main"])).toEqual([["main", "client/main.py"], ["main", "server/main.py"]]);
  });
});

describe("the caption", () => {
  test("points out where the program starts and what everything leans on", () => {
    const index = indexOf({
      "bin/main.ts": { uses: { "core/a.ts": ["a"], "ui/a.ts": ["ui"] } }, "bin/args.ts": {}, "ui/a.ts": { uses: { "core/a.ts": ["a"] } }, "ui/b.ts": {}, "api/a.ts": { uses: { "core/a.ts": ["a"] } }, "api/b.ts": {}, "core/a.ts": {}, "core/b.ts": {},
    });
    index.entryPoints = [{ file: index.files.findIndex((file) => file.path === "bin/main.ts"), kind: "bin", name: "serve", reason: "" }];
    expect(plateCaption(atlasPlate(buildAtlas(index), ""))).toBe("The program starts in `bin`. Everything here leans on `core`.");
  });

  test("does not say that a library starts anywhere", () => {
    const index = indexOf({ "source/main.ts": { uses: { "util/a.ts": ["a"] } }, "source/other.ts": {}, "util/a.ts": {}, "util/b.ts": {} });
    const at = (path: string) => index.files.findIndex((file) => file.path === path);
    // What is most surely where one comes in stands first. A page that shows the library off does not make it a program.
    index.entryPoints = [{ file: at("source/main.ts"), kind: "exports", name: "serve", reason: "" }, { file: at("util/b.ts"), kind: "convention", name: "index.html", reason: "" }];
    expect(plateCaption(atlasPlate(buildAtlas(index), ""))).toStartWith("Other programs use it through `source`.");
  });

  test("names a part once when most of the code is where the program starts", () => {
    const index = indexOf({ "main.ts": { lines: 900, uses: { "a.ts": ["a"] } }, "a.ts": {}, "b.ts": {} });
    index.entryPoints = [{ file: index.files.findIndex((file) => file.path === "main.ts"), kind: "bin", name: "serve", reason: "" }];
    expect(plateCaption(atlasPlate(buildAtlas(index), ""))).toBe("The program starts in `main.ts`, which also holds most of the code.");
    index.entryPoints = [];
    expect(plateCaption(atlasPlate(buildAtlas(index), ""))).toBe("Most of the code is in `main.ts`.");
  });

  test("a library starts nowhere: others use it, in C through its header", () => {
    const index = indexOf({ "kit.c": { lines: 900, uses: { "kit.h": [] } }, "kit.h": { lines: 90 }, "extra.c": { uses: { "kit.h": [] } } });
    const way = (path: string, name: string) => ({ file: index.files.findIndex((file) => file.path === path), kind: "exports" as const, name, reason: "" });
    index.entryPoints = [way("kit.h", "kit.h"), way("kit.c", "kit.h")];
    expect(plateCaption(atlasPlate(buildAtlas(index), ""))).toBe("Most of the code is in `kit.c`. Other programs use it through `kit.h`.");
    index.entryPoints = [way("kit.c", "kit")];
    expect(plateCaption(atlasPlate(buildAtlas(index), ""))).toBe("Other programs use it through `kit.c`, which also holds most of the code.");
  });

  test("a script beside a program is not where the program starts", () => {
    const index = indexOf({ "scripts/release.ts": {}, "scripts/notes.ts": {}, "src/main.ts": { uses: { "src/a.ts": ["a"] } }, "src/a.ts": {}, "docs/build.ts": {}, "docs/more.ts": {} });
    const way = (path: string) => ({ file: index.files.findIndex((file) => file.path === path), kind: "main-function" as const, name: path, reason: "" });
    index.entryPoints = [way("scripts/release.ts"), way("src/main.ts")];
    expect(atlasPlate(buildAtlas(index), "").doors.map(({ path }) => path)).toEqual(["src/main.ts"]);
    expect(atlasPlate(buildAtlas(index), "scripts").doors.map(({ path }) => path)).toEqual(["scripts/release.ts"]);
    index.entryPoints = [way("scripts/release.ts")];
    expect(atlasPlate(buildAtlas(index), "").doors.map(({ path }) => path)).toEqual(["scripts/release.ts"]);
  });

  test("says so when the parts are separate, and says nothing about one box", () => {
    expect(plateCaption(atlasPlate(buildAtlas(indexOf({ "a.ts": {}, "b.ts": {}, "c.ts": {} })), ""))).toBe("These parts do not use each other.");
    expect(plateCaption(atlasPlate(buildAtlas(indexOf({ "a.ts": {} })), ""))).toBe("");
  });
});
