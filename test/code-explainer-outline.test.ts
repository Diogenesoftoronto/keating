import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import {
  codeExplainerOutlineIssues, codeExplainerSpecIssues, type CodeExplainerOutline, type CodeExplainerOutlineStep, type CodeExplainerSpec,
} from "../packages/learner-contracts/src/code-explainer.js";
import { changeOutline, compileExplainer, outlineToSpec, planTiming, tourOutline, writeNarration, type NarrationRequest, type OutlineWithFiles } from "../shared/code-explainer/index.js";
import { buildAtlas, buildCodebaseIndex, createMemorySource, type Atlas } from "../shared/codebase/index.js";
import type { ChangeStep, ChangeWalkthrough, Citation, CodebaseTour, TourStop } from "../shared/codebase/types.js";

const sha = "a".repeat(40);
const SOURCES: Record<string, string> = {
  "src/cli/main.ts": "import { serveWeb } from './web.js';\n\nexport function main(argv: string[]) {\n  const flags = read(argv);\n  return serveWeb(flags.root);\n}\n",
  "src/cli/web.ts": "import { spawn } from 'node:child_process';\n\nexport function serveWeb(root: string) {\n  const env = { ...process.env, ROOT: root };\n  return spawn('node', ['server.js'], { env });\n}\n",
  "src/cli/flags.ts": "export function read(argv: string[]) {\n  return { root: argv[1] ?? '.' };\n}\n",
  "server/files.ts": "import { readFile } from 'node:fs/promises';\n\nexport async function answer(path: string) {\n  if (path.startsWith('..')) return refuse();\n  return readFile(path);\n}\n",
};
const cut = (path: string, startLine: number, endLine: number) => SOURCES[path]!.split("\n").slice(startLine - 1, endLine).join("\n");
const cite = (path: string, startLine: number, endLine: number): Citation => ({ path, startLine, endLine, sha, excerptHash: "0".repeat(16) });
const stop = (id: string, path: string, startLine: number, endLine: number, symbol: string, why: string, next: TourStop["next"] = []): TourStop => ({
  id, kind: "module", title: `What ${symbol} does`, path, startLine, endLine, symbols: [symbol], why, module: "", prerequisites: [], next,
  citation: cite(path, startLine, endLine), excerpt: cut(path, startLine, endLine),
});
const tour: CodebaseTour = {
  schemaVersion: 1, repo: { owner: null, name: "lantern", sha },
  stops: [
    stop("entry:main", "src/cli/main.ts", 3, 6, "main", "The command starts here. It reads the flags and hands the folder over.", [{ to: "spine:web", via: "calls `serveWeb`", line: 5 }, { to: "module:flags", via: "calls `read`", line: 4 }]),
    stop("spine:web", "src/cli/web.ts", 3, 6, "serveWeb", "The server is a child process. The folder travels in an environment variable.", [{ to: "module:files", via: "starts the server" }]),
    stop("module:flags", "src/cli/flags.ts", 1, 3, "read", "A flag that is missing means the folder you are in."),
    stop("module:files", "server/files.ts", 3, 6, "answer", "Every read passes this check first. A path that leaves the folder is refused."),
  ],
};
const paths = [...Object.keys(SOURCES), "README.md", "src/cli/help.ts", "server/log.ts"];

function spec(made: OutlineWithFiles | null): CodeExplainerSpec {
  if (!made) throw new Error("There was nothing to show");
  expect(codeExplainerOutlineIssues(made.outline, made.files)).toEqual([]);
  const built = outlineToSpec(made.outline, made.files);
  expect(codeExplainerSpecIssues(built)).toEqual([]);
  return built;
}
const atlasOf = async (files: Record<string, string>): Promise<Atlas> => buildAtlas((await buildCodebaseIndex(createMemorySource({ files, name: "lantern" }))).index);
const atlas = await atlasOf({ ...SOURCES, "README.md": "# Lantern\n\nServes a folder.\n", "src/cli/help.ts": "export const help = 'lantern [folder]';\n", "server/log.ts": "export const log = console.log;\n" });
const pathsShown = ({ scenes }: CodeExplainerSpec) => scenes.flatMap(({ layout }) => layout.type === "code" ? [layout.path] : layout.type === "split" ? [layout.code.path] : []);

describe("a film from part of a tour", () => {
  test("visits the chosen stops in the order given, and skips ids the tour no longer has", () => {
    const made = tourOutline(tour, { stops: ["module:files", "gone", "entry:main", "module:files"], paths });
    expect(made!.outline.steps.map((step) => step.id)).toEqual(["module:files", "entry:main"]);
    const film = spec(made);
    expect(pathsShown(film)).toEqual(["server/files.ts", "src/cli/main.ts"]);
    // The page beside the film finds a stop again by its id.
    expect(film.scenes.map((scene) => scene.id)).toEqual(expect.arrayContaining(["module:files", "entry:main"]));
  });

  test("opens with where it is and what leads there, and closes with the question", () => {
    const film = spec(tourOutline(tour, { stops: ["spine:web", "module:flags"], title: "From a flag to a server", paths, check: { question: "Where does the folder go next?" } }));
    expect(film.title).toBe("From a flag to a server");
    expect(film.scenes[0]!.narration).toBe("From a flag to a server. We are in src/cli, in the lantern repository. We get here from main, which calls serveWeb.");
    const last = film.scenes.at(-1)!;
    expect(last.layout).toMatchObject({ type: "recap", check: { question: "Where does the folder go next?" } });
    expect(last.narration).toEndWith("Now one for you. Where does the folder go next?");
  });

  test("says what leads to its first stop, and nothing about the way to a later one", () => {
    const narration = (stops: string[]) => spec(tourOutline(tour, { stops })).scenes[0]!.narration;
    expect(narration(["module:flags", "spine:web"])).toContain("We get here from main, which calls read.");
    expect(narration(["entry:main", "module:files"])).not.toContain("We get here");
  });

  test("draws no line from a package file to code that it does not name", () => {
    const setup: TourStop = { ...stop("layout:setup", "src/cli/flags.ts", 1, 3, "setup", "This describes the package.", [{ to: "spine:web", via: "leads to `src/cli/web.ts`" }]), kind: "layout" };
    const named = { ...setup, id: "layout:named", next: [{ ...setup.next[0]!, line: 2 }] };
    const edges = (first: typeof setup) => tourOutline({ ...tour, stops: [first, tour.stops[1]!] })!.outline.steps[0]!.edges;
    expect(edges(setup)).toBeUndefined();
    expect(edges(named)).toHaveLength(1);
  });

  test("says so when its stops lie in different folders, and lets the page say something else", () => {
    expect(spec(tourOutline(tour, { stops: ["spine:web", "module:files"] })).scenes[0]!.narration).toContain("This part of lantern crosses src and server.");
    expect(spec(tourOutline(tour, { stops: ["spine:web"], opening: "You have seen the command. Now the server." })).scenes[0]!.narration).toEndWith("You have seen the command. Now the server.");
  });

  test("one stop is enough, and keeps its own title", () => {
    const film = spec(tourOutline(tour, { stops: ["module:files"] }));
    expect(film.title).toBe("What answer does");
    expect(planTiming(film).total).toBeLessThan(60);
  });

  test("stays under two minutes, however much there is to say", () => {
    const many = { ...tour, stops: Array.from({ length: 30 }, (_, index) => ({ ...tour.stops[index % 4]!, id: `stop-${index}`, why: "It checks the path before anything is read, because a tutor may ask for any file. ".repeat(12) })) };
    expect(planTiming(spec(tourOutline(many, { paths }))).total).toBeLessThan(125);
    expect(planTiming(spec(tourOutline(many, { stops: many.stops.slice(3, 8).map((stop) => stop.id), paths }))).total).toBeLessThan(125);
    expect(planTiming(spec(tourOutline(many, { stops: ["stop-1", "stop-2"], seconds: 40 }))).total).toBeLessThan(70);
  });

  test("is null when nothing can be shown", () => {
    expect(tourOutline(tour, { stops: ["gone"] })).toBeNull();
    expect(tourOutline({ ...tour, stops: [{ ...tour.stops[0]!, excerpt: "" }] })).toBeNull();
  });
});

const changed = (id: string, kind: ChangeStep["kind"], path: string, sides: Pick<ChangeStep, "before" | "after">, title: string): ChangeStep => ({
  id, kind, title, what: "The folder is now checked.", why: "A tutor could read any file before.", path, module: "", symbols: ["answer"], ...sides,
  excerpts: { ...(sides.before ? { before: cut(path, sides.before.startLine, sides.before.endLine) } : {}), ...(sides.after ? { after: cut(path, sides.after.startLine, sides.after.endLine) } : {}) },
});
const walkthrough: ChangeWalkthrough = {
  schemaVersion: 1, repo: { owner: null, name: "lantern" }, from: "b".repeat(40), to: sha, title: "Check every path", summary: "Nothing outside the folder is read any more.",
  steps: [
    changed("modified:files", "modified", "server/files.ts", { before: cite("server/files.ts", 3, 5), after: cite("server/files.ts", 3, 6) }, "`answer` checks first"),
    changed("removed:flags", "removed", "src/cli/flags.ts", { before: cite("src/cli/flags.ts", 1, 3), after: null }, "`read` is gone"),
  ],
  affected: { modules: [], stops: [], questions: [] },
};
const wholeFiles = { added: [], removed: ["src/cli/flags.ts"], modified: ["server/files.ts"], moved: [] };

describe("a film from a change", () => {
  test("shows both sides of an edit and the old side of a removal", () => {
    const film = spec(changeOutline(walkthrough, { files: wholeFiles, paths }));
    expect(film.scenes.map((scene) => scene.id)).toEqual(expect.arrayContaining(["modified:files", "removed:flags"]));
    const layouts = Object.fromEntries(film.scenes.map((scene) => [scene.id, scene.layout]));
    expect(layouts["modified:files"]).toMatchObject({ type: "diff", before: { path: "server/files.ts" }, after: { path: "server/files.ts" } });
    expect(layouts["removed:flags"]).toMatchObject({ type: "diff", before: { path: "src/cli/flags.ts", startLine: 1, endLine: 3 } });
    expect(layouts["removed:flags"]).not.toHaveProperty("after");
    expect(film.repo).toEqual({ name: "lantern", commit: sha, baseCommit: "b".repeat(40) });
  });

  test("brings in the new lines when something only they contain is said, be it an attribute", () => {
    const place = { path: "src/Round.tsx", startLine: 1, endLine: 1 };
    const film = outlineToSpec({
      title: "A mark", kind: "change",
      steps: [{ id: "round", title: "The round marks itself", why: "The page could not tell. Now the section carries data-open-work while there is something to lose.", ...place, before: place, change: "changed" }],
    }, [
      { path: place.path, language: "tsx", source: 'return <section className="round">;', revision: "before" },
      { path: place.path, language: "tsx", source: 'return <section className="round" data-open-work={open}>;' },
    ]);
    const first = [{ startLine: 1, endLine: 1 }];
    expect(film.scenes.find((scene) => scene.id === "round")!.layout).toMatchObject({ type: "diff", steps: [{ before: first }, { cue: "data-open-work", after: first }] });
  });

  test("opens for one pull request, or for someone who has been away", () => {
    expect(spec(changeOutline(walkthrough, { files: wholeFiles })).scenes[0]!.narration).toEndWith("Here is what changed, and why it matters.");
    expect(spec(changeOutline(walkthrough, { files: wholeFiles, opening: "Here is what changed since you were last here." })).scenes[0]!.narration).toEndWith("Here is what changed since you were last here.");
  });
});

describe("a film that opens on the map of its repository", () => {
  const mapOf = (film: CodeExplainerSpec) => {
    const scene = film.scenes.find(({ layout }) => layout.type === "map");
    return scene?.layout.type === "map" ? { narration: scene.narration, ...scene.layout } : undefined;
  };
  const kinds = (film: CodeExplainerSpec) => film.scenes.slice(0, 3).map((scene) => scene.layout.type);

  test("starts with the whole, goes into the part its stops are in, and lights their files there", () => {
    const film = spec(tourOutline(tour, { stops: ["spine:web", "module:flags"], title: "From a flag to a server", atlas }));
    // The map says where we are, so the title only says how we got here, and there is no file tree to say it again.
    expect(film.scenes[0]!.narration).toBe("From a flag to a server. We get here from main, which calls serveWeb.");
    expect(film.scenes.map((scene) => scene.layout.type)).not.toContain("tree");
    expect(mapOf(film)).toMatchObject({
      name: "lantern", narration: "Here is lantern as a whole. We're going into src/cli. What we'll look at is in two files. We'll start with web.ts.",
      steps: [
        {}, { cue: "We're going into", into: "src/cli" }, { cue: "What we'll look at is in", into: "src/cli", boxes: ["src/cli/web.ts", "src/cli/flags.ts"] },
        { cue: "We'll start with", into: "src/cli", boxes: ["src/cli/web.ts"] },
      ],
    });
  });

  test("names the parts when its stops are spread over several, and the file when there is only one", () => {
    const spread = spec(tourOutline(tour, { stops: ["module:files", "spine:web"], atlas }));
    expect(mapOf(spread)!.narration).toBe("Here is lantern as a whole. What we'll look at is in two of its parts, server and src/cli. We'll start with files.ts.");
    expect(mapOf(spread)!.steps.at(-1)).toEqual({ cue: "We'll start with", boxes: ["server"] });
    const single = spec(tourOutline(tour, { stops: ["module:files"], atlas }));
    expect(mapOf(single)!.narration).toBe("Here is lantern as a whole. We're going into server. What we'll look at is in one file, files.ts.");
  });

  test("a change goes there too, and then shows what became of whole files", () => {
    const marked = spec(changeOutline(walkthrough, { files: wholeFiles, atlas }));
    expect(kinds(marked)).toEqual(["title", "map", "tree"]);
    expect(mapOf(marked)!.narration).toBe("Here is lantern as a whole. What we'll look at is in two of its parts, server and src/cli.");
    const unmarked = spec(changeOutline({ ...walkthrough, steps: walkthrough.steps.slice(0, 1) }, { atlas }));
    expect(kinds(unmarked)).toEqual(["title", "map", "diff"]);
    expect(mapOf(unmarked)!.narration).toBe("Here is lantern as a whole. The change takes us into server. What we'll look at is in one file, files.ts.");
  });

  test("a file that is gone lights the folder it was in, and without a place on the map there is none", async () => {
    const { [walkthrough.steps[1]!.path]: _gone, ...left } = SOURCES;
    const now = await atlasOf({ ...left, "src/cli/help.ts": "export const help = 1;\n" });
    const gone = changed("removed:flags", "removed", "src/cli/flags.ts", { before: cite("src/cli/flags.ts", 1, 3), after: null }, "`read` is gone");
    expect(mapOf(spec(changeOutline({ ...walkthrough, steps: [gone] }, { atlas: now })))).toMatchObject({ narration: "Here is lantern as a whole. What we'll look at is in src/cli.", steps: [{}, { boxes: ["src/cli"] }] });
    const nowhere = { ...gone, path: "flags.ts", before: { ...gone.before!, path: "flags.ts" } };
    expect(mapOf(spec(changeOutline({ ...walkthrough, steps: [nowhere] }, { atlas: now })))).toBeUndefined();
    // A repository of one file is not worth a map.
    expect(mapOf(spec(tourOutline(tour, { stops: ["module:files"], atlas: await atlasOf({ "server/files.ts": SOURCES["server/files.ts"]! }) })))).toBeUndefined();
  });

  test("whatever the repository, every file it visits is in a lit box, and the film can be made", async () => {
    const folder = fc.oneof(
      { weight: 9, arbitrary: fc.array(fc.constantFrom("core", "[slug]", "設定"), { maxLength: 3 }) }, { weight: 1, arbitrary: fc.constantFrom(["__tests__"], ["src/main/java/com/acme/a-very-long-name-for-a-folder", "a b"]) },
    ).map((names) => names.map((name) => `${name}/`).join(""));
    const file = fc.tuple(folder, fc.constantFrom("live-", "Chat", "use_", "index", "x".repeat(60)), fc.nat(30), fc.constantFrom(".ts", ".ts", ".ts", ".test.ts", ".md", ".json")).map(([where, start, number, end]) => `${where}${start}${number}${end}`);
    const repositories = fc.uniqueArray(file, { minLength: 1, maxLength: 80, size: "max" }).chain((all) => fc.record({
      all: fc.constant(all.sort()), uses: fc.array(fc.tuple(fc.nat(all.length - 1), fc.nat(all.length - 1)), { maxLength: 80 }),
      // Neighbours, as the stops about one part of a repository are, or files from anywhere.
      visited: fc.oneof(
        fc.tuple(fc.nat(all.length - 1), fc.integer({ min: 1, max: 3 })).map(([from, count]) => all.slice(from, from + count).map((_, index) => from + index)),
        fc.uniqueArray(fc.nat(all.length - 1), { minLength: 1, maxLength: 6 }),
      ),
    }));
    let [drawn, entered] = [0, 0];
    await fc.assert(fc.asyncProperty(repositories, async ({ all, uses, visited }) => {
      const up = (path: string) => "../".repeat(path.split("/").length - 1) || "./";
      const made = await atlasOf(Object.fromEntries(all.map((path, index) => [path, path.endsWith(".ts")
        ? `${uses.filter(([from]) => from === index).map(([, to]) => `import "${up(path)}${all[to]!.replace(/\.ts$/, "")}";\n`).join("")}export const value${index} = 1;\n`
        : path.endsWith(".md") ? "# Words\n\nSome words.\n" : "{}\n"])));
      const stops = visited.map((at): TourStop => ({ ...tour.stops[0]!, id: all[at]!, path: all[at]!, endLine: 1, next: [], excerpt: "export const value = 1;", citation: cite(all[at]!, 1, 1) }));
      const film = spec(tourOutline({ ...tour, stops }, { stops: stops.map(({ id }) => id), atlas: made }));
      const map = mapOf(film);
      if (!map) return;
      drawn++;
      const { into, boxes = [] } = map.steps.find((step) => step.boxes)!;
      if (into !== undefined) entered++;
      const position = new Map(made.index.files.map(({ path }, index) => [path, index]));
      for (const { path } of stops) expect(boxes.filter((id) => made.nodes.get(id)!.files.includes(position.get(path)!)), path).toHaveLength(1);
      if (drawn % 6 === 0) expect(compileExplainer(film, planTiming(film))).toContain('class="level"');
    }), { numRuns: 60 });
    expect(drawn).toBeGreaterThan(30);
    expect(entered).toBeGreaterThan(10);
  }, 60_000);
});

describe("how one piece leads to another", () => {
  const lead = (via: string, to: TourStop = tour.stops[3]!): { said: string; label: string | undefined } => {
    const film = spec(tourOutline({ ...tour, stops: [{ ...tour.stops[0]!, next: [{ to: to.id, via }] }, { ...tour.stops[1]!, next: [{ to: tour.stops[0]!.id, via: "calls `main`" }] }, to] }));
    const scene = film.scenes.find(({ layout }) => layout.type === "flow")!;
    return { said: scene.narration.split(/(?<=\.) (?=main|serveWeb)/)[1]!, label: scene.layout.type === "flow" ? scene.layout.edges[0]!.label : undefined };
  };

  test.each([
    // The box at the end of an arrow is called by its name, so the arrow does not have to repeat it.
    ["calls `answer`", "main calls answer.", "calls"],
    ["creates an `answer`", "main creates an answer.", "creates"],
    ["takes `answer` from `server/files.ts`", "main takes answer from files.ts.", "takes"],
    ["takes `answer`, `refuse` and `readEverything` from `server/files.ts`", "main takes answer, refuse and readEverything from files.ts.", "takes answer and 2 more"],
    ["leads to `server/files.ts`", "main leads to files.ts.", "leads to files.ts"],
    ["is tested in `server/files.ts`", "main is tested in files.ts.", "tested in files.ts"],
    ["starts the server", "main starts the server, in files.ts.", "starts the server"],
    ["the folder", "main leads to answer, through the folder.", "the folder"],
  ])("%s", (via, said, label) => {
    expect(lead(via)).toEqual({ said, label });
  });

  test("leaves the folders out of what is said, unless two files would sound the same", () => {
    const told = (why: string, kind: "tour" | "change" = "tour") => {
      const film = kind === "tour" ? tourOutline({ ...tour, stops: [{ ...tour.stops[3]!, why }] }) : changeOutline({ ...walkthrough, steps: [{ ...walkthrough.steps[0]!, what: why, why: "" }] });
      return spec(film).scenes.find((scene) => scene.id.endsWith(":files"))!.narration.replace(/^.*?files\.ts\. /, "");
    };
    expect(told("`main` calls it on line 5 of `src/cli/main.ts`. See https://example.com/docs/files.html for more.")).toBe("main calls it on line 5 of main.ts. See https://example.com/docs/files.html for more.");
    expect(told("It took over from `old/server/files.ts`, and `web/a/index.ts` uses it.")).toBe("It took over from old/server/files.ts, and a/index.ts uses it.");
    expect(told("It moved here from `old/server/log.ts`.", "change")).toContain("It moved here from old/server/log.ts.");
  });
});

describe("any outline the contract accepts", () => {
  const words = fc.oneof(
    { weight: 4, arbitrary: fc.constantFrom("It reads the file.", "`loadConfig` runs first, e.g. when the page opens.", "Why? Because!", "→ …", "``", "x".repeat(300), "Calls `main()` then `Store.save(value)`.", "👩‍👩‍👧‍👦".repeat(20), "これは設定を読みます。次に開始します。", "مرحبا بالعالم", "a\nb\n\nc", "100% <b>bold</b> & \"quoted\"", "$& $1 \\", "- item", "word ".repeat(80)) },
    { weight: 1, arbitrary: fc.string({ minLength: 1, maxLength: 30, unit: "grapheme" }) },
  );
  const label = words.map((text) => [...text.replace(/\s+/g, " ")].slice(0, 100).join(""));
  const name = fc.constantFrom("main", "loadConfig", "start_server", "Store.save", "fs::read", "$el", "constructor", "__proto__", "default", "x".repeat(60), "Ünïcode", "処理");
  const path = fc.constantFrom("src/main.ts", "src/config/load.ts", "index.ts", "lib/index.ts", "a b/ü.py", "web/[...path].ts", "Dockerfile", `${"deep/".repeat(20)}file.rs`, `${"x".repeat(200)}.go`, "日本語/処理.rb");
  const LINES = ["export function main() {", "  const config = loadConfig(path);", "", "\tstart_server(config);", "}", "x".repeat(400), "const text = `line ${value}`;", "🙂", "class Store { save() {} }", "/* open", "'unterminated", "</script>"];
  const place = fc.record({ path, startLine: fc.integer({ min: 1, max: 80 }), length: fc.integer({ min: 0, max: 45 }) }).map(({ length, ...where }) => ({ ...where, endLine: where.startLine + length }));
  const step = fc.record({
    place, title: label, why: fc.array(words, { minLength: 1, maxLength: 4 }).map((texts) => texts.join(" ")),
    before: fc.option(place, { nil: undefined }), change: fc.constantFrom("added", "changed", "removed", undefined),
    symbols: fc.array(name, { maxLength: 4 }), edges: fc.array(fc.record({ to: fc.oneof(name, path, fc.constantFrom("step-1", "step-3", "src/", "/")), label, line: fc.integer({ min: 1, max: 90 }) }), { maxLength: 5 }),
  });
  const outlines = fc.record({
    title: label, change: fc.boolean(), steps: fc.array(step, { minLength: 1, maxLength: 16 }), subtitle: fc.option(words, { nil: undefined }), opening: fc.option(words, { nil: undefined }),
    seconds: fc.option(fc.integer({ min: 30, max: 600 }), { nil: undefined }), context: fc.uniqueArray(fc.integer({ min: 0, max: 99 }).map((number) => `docs/${number % 7}/f${number}.md`), { maxLength: 40 }),
  }).map(({ change: changed, steps, context, ...rest }) => {
    // The same line of the same file reads the same wherever it is quoted.
    const quote = ({ path: file, startLine, endLine }: { path: string; startLine: number; endLine: number }, revision?: "before") => ({
      path: file, language: "typescript", startLine, ...(revision ? { revision } : {}),
      source: `${Array.from({ length: endLine - startLine + 1 }, (_, index) => LINES[((startLine + index) * 7 + file.length + (revision ? 1 : 0)) % LINES.length]).join("\n")}\n`,
    });
    const outline: CodeExplainerOutline = {
      ...rest, kind: changed ? "change" : "tour", paths: context,
      steps: steps.map(({ place: own, before, change, ...said }): CodeExplainerOutlineStep => ({ ...said, ...own, ...(changed && change ? { change } : {}), ...(changed && before && change !== "removed" ? { before } : {}) })),
    };
    const files = steps.flatMap(({ place: own, before, change }) => [quote(own, changed && change === "removed" ? "before" : undefined), ...(changed && before && change !== "removed" ? [quote(before, "before")] : [])]);
    return { outline, files };
  });

  test("becomes a valid explainer that compiles, the same one every time", () => {
    let accepted = 0;
    fc.assert(fc.property(outlines, ({ outline, files }) => {
      if (codeExplainerOutlineIssues(outline, files).length) return;
      accepted++;
      const built = outlineToSpec(outline, files);
      expect(codeExplainerSpecIssues(built)).toEqual([]);
      expect(JSON.stringify(outlineToSpec(outline, files))).toBe(JSON.stringify(built));
      // Laying out every scene takes most of the time, so not every one of them goes that far.
      if (accepted % 5 === 0) expect(compileExplainer(built, planTiming(built))).toContain("data-composition-id");
    }), { numRuns: 40 });
    expect(accepted).toBeGreaterThan(20);
  }, 30_000);
});

describe("narration written by a model", () => {
  const { outline, files } = tourOutline(tour, { stops: ["entry:main", "spine:web"] })!;
  const said = ["First main reads the flags, and then it hands the folder to the server.", "Then serveWeb starts another process, and the folder goes along in its environment."];
  const reply = (...texts: unknown[]) => JSON.stringify({ steps: texts.map((narration, index) => ({ step: index + 1, narration })) });

  test("is asked for once, with the code each step shows, and used when every step holds up", async () => {
    const asked: NarrationRequest[] = [];
    const written = await writeNarration(outline, async (request) => { asked.push(request); return `Here you go:\n\`\`\`json\n${reply(...said)}\n\`\`\``; }, { files });
    expect(written).toEqual({ source: "model", problems: [], narration: { "entry:main": said[0]!, "spine:web": said[1]! } });
    expect(asked).toHaveLength(1);
    expect(asked[0]!.prompt).toContain("5    return serveWeb(flags.root);");
    const film = outlineToSpec(outline, files, { narration: written.narration });
    expect(codeExplainerSpecIssues(film)).toEqual([]);
    expect(film.scenes.find((scene) => scene.id === "spine:web")!.narration).toBe(said[1]!);
  });

  const refused: Array<[string, () => Promise<string>, string]> = [
    ["the request fails", async () => { throw new Error("no key"); }, "The request failed: no key"],
    ["the reply is prose", async () => "I cannot help with that.", "The reply is not JSON."],
    ["a step is missing", async () => reply(said[0]), "Step 2 has no narration."],
    ["a step does not exist", async () => reply(...said, said[0]), "The reply has an entry that is not one of the steps."],
    ["it names a function nobody showed it", async () => reply(said[0], "Then the server calls dropDatabase and everything is gone for good."), "Step 2 names dropDatabase, which the outline does not contain."],
    ["it names a file nobody showed it", async () => reply(said[0], "The next part of the story lives in secrets.ts, so open it."), "Step 2 names secrets.ts, which the outline does not contain."],
    ["it points at a line that is not on screen", async () => reply("Look at line 90, where the whole story really begins.", said[1]), "Step 1 talks about line 90, which is not on screen."],
    ["it reads code aloud", async () => reply("Here we write const flags = read(argv); and carry on from there.", said[1]), "Step 1 reads code aloud."],
    ["it brings markup", async () => reply("**First** the command reads its flags, and then it goes on.", said[1]), "Step 1 contains markup."],
    ["it runs on and on", async () => reply(`${said[0]} `.repeat(20), said[1]), "Step 1 has"],
    ["it says nothing", async () => reply("Look here.", said[1]), "Step 1 is too short to say anything."],
  ];
  for (const [name, complete, problem] of refused) {
    test(`is turned down as a whole when ${name}`, async () => {
      const written = await writeNarration(outline, complete, { files });
      expect(written.source).toBe("template");
      expect(written.problems.join("\n")).toContain(problem);
      // Never half a script by one voice and half by another.
      expect(Object.values(written.narration)).not.toContain(said[0]!);
      expect(Object.values(written.narration)).not.toContain(said[1]!);
      expect(codeExplainerSpecIssues(outlineToSpec(outline, files, { narration: written.narration }))).toEqual([]);
    });
  }
});
