import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import {
  codeExplainerOutlineIssues, codeExplainerSpecIssues, type CodeExplainerOutline, type CodeExplainerOutlineStep, type CodeExplainerSpec,
} from "../packages/learner-contracts/src/code-explainer.js";
import { changeOutline, compileExplainer, outlineToSpec, planTiming, tourOutline, writeNarration, type NarrationRequest, type OutlineWithFiles } from "../shared/code-explainer/index.js";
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

describe("a film from a change", () => {
  const step = (id: string, kind: ChangeStep["kind"], path: string, sides: Pick<ChangeStep, "before" | "after">, title: string): ChangeStep => ({
    id, kind, title, what: "The folder is now checked.", why: "A tutor could read any file before.", path, module: "", symbols: ["answer"], ...sides,
    excerpts: { ...(sides.before ? { before: cut(path, sides.before.startLine, sides.before.endLine) } : {}), ...(sides.after ? { after: cut(path, sides.after.startLine, sides.after.endLine) } : {}) },
  });
  const walkthrough: ChangeWalkthrough = {
    schemaVersion: 1, repo: { owner: null, name: "lantern" }, from: "b".repeat(40), to: sha, title: "Check every path", summary: "Nothing outside the folder is read any more.",
    steps: [
      step("modified:files", "modified", "server/files.ts", { before: cite("server/files.ts", 3, 5), after: cite("server/files.ts", 3, 6) }, "`answer` checks first"),
      step("removed:flags", "removed", "src/cli/flags.ts", { before: cite("src/cli/flags.ts", 1, 3), after: null }, "`read` is gone"),
    ],
    affected: { modules: [], stops: [], questions: [] },
  };
  const files = { added: [], removed: ["src/cli/flags.ts"], modified: ["server/files.ts"], moved: [] };

  test("shows both sides of an edit and the old side of a removal", () => {
    const film = spec(changeOutline(walkthrough, { files, paths }));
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
    expect(spec(changeOutline(walkthrough, { files })).scenes[0]!.narration).toEndWith("Here is what changed, and why it matters.");
    expect(spec(changeOutline(walkthrough, { files, opening: "Here is what changed since you were last here." })).scenes[0]!.narration).toEndWith("Here is what changed since you were last here.");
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
