import { describe, expect, test } from "bun:test";
import {
  CODE_EXPLAINER_LIMITS,
  codeExplainerOutlineIssues,
  codeExplainerSourceLines,
  codeExplainerSpecIssues,
  codeExplainerWords,
  findCodeExplainerCue,
  findCodeExplainerFile,
  validateCodeExplainerOutline,
  validateCodeExplainerSpec,
  type CodeExplainerFile,
  type CodeExplainerLayout,
  type CodeExplainerMapLevel,
  type CodeExplainerOutline,
  type CodeExplainerSpec,
} from "../src/index.js";
import { projectTeachingPolicyDecision, teachingPolicyDecisionRequest, type TeachingPolicyTurn } from "../src/judgement/teaching-policy.js";

const numbered = (count: number, text = "const value") => Array.from({ length: count }, (_, index) => `${text}${index + 1} = ${index + 1};`).join("\n");

const files = (): CodeExplainerFile[] => [
  { path: "src/gate.ts", language: "typescript", source: `${numbered(40)}\nexport function allow(path) {}\n` },
  { path: "src/server.ts", language: "typescript", source: numbered(20), startLine: 101 },
  { path: "src/gate.ts", language: "typescript", source: numbered(30), revision: "before" },
];

const scene = (layout: CodeExplainerLayout, narration = "First the gate opens, then the server answers.") =>
  ({ id: "one", title: "The gate", narration, layout });

function spec(...layouts: CodeExplainerLayout[]): CodeExplainerSpec {
  return {
    version: 1, title: "How a request gets in", files: files(), paths: ["README.md", "src/deep/other.ts"],
    scenes: layouts.map((layout, index) => ({ ...scene(layout), id: `scene-${index}` })),
  };
}

const flow = {
  nodes: [
    { id: "gate", label: "Check the path", path: "src/gate.ts", startLine: 38, endLine: 41, symbol: "allow" },
    { id: "server", label: "Answer", path: "src/server.ts" },
    { id: "disk", label: "Disk" },
  ],
  edges: [{ id: "a", from: "gate", to: "server", label: "allowed" }, { id: "b", from: "server", to: "disk" }],
};

const whole: CodeExplainerMapLevel = {
  rows: [
    [{ id: "app", label: "app", purpose: "What people see.", lines: 900, inside: { rows: [[{ id: "app/page.ts", label: "page.ts", lines: 40 }], [{ id: "app/api", label: "api", lines: 300 }]], links: [{ from: "app/page.ts", to: "app/api" }] } }],
    [{ id: "core", label: "core", lines: 2_000 }, { id: "docs", label: "docs" }],
  ],
  links: [{ from: "app", to: "core" }],
};

const everyLayout: CodeExplainerLayout[] = [
  { type: "title", kicker: "Guided tour" },
  { type: "tree", root: "src", marks: [{ path: "src/gate.ts", change: "changed" }], steps: [{ paths: ["src/gate.ts"] }, { cue: "the server", paths: ["src/server.ts", "src/deep"] }] },
  { type: "code", path: "src/server.ts", startLine: 105, endLine: 118, steps: [{ highlight: [] }, { cue: "then the server", note: "Answers here.", highlight: [{ startLine: 105, endLine: 107 }, { startLine: 118, endLine: 118 }] }] },
  { type: "code", path: "src/gate.ts", revision: "before", startLine: 1, endLine: 30, steps: [{ highlight: [{ startLine: 30, endLine: 30 }] }] },
  { type: "diff", before: { path: "src/gate.ts", startLine: 1, endLine: 10 }, after: { path: "src/gate.ts", startLine: 1, endLine: 12 }, steps: [{ before: [{ startLine: 2, endLine: 3 }] }, { after: [{ startLine: 2, endLine: 5 }] }] },
  { type: "flow", ...flow, steps: [{ nodes: ["gate"] }, { cue: "answers", edges: ["a", "b"] }] },
  { type: "split", code: { path: "src/gate.ts", startLine: 1, endLine: 41 }, flow, steps: [{ highlight: [{ startLine: 41, endLine: 41 }], nodes: ["gate"] }] },
  { type: "recap", points: [{ text: "The gate decides." }, { text: "The server only answers.", cue: "server answers" }], check: { question: "What if the gate says no?", answer: "The server never runs." } },
  { type: "map", name: "gatehouse", whole, steps: [{}, { cue: "the gate opens", into: "app", note: "What people see." }, { cue: "the server", into: "app", boxes: ["app/api"] }, { boxes: ["app", "core"] }] },
];

describe("code explainer spec", () => {
  test("accepts every layout, and survives a round trip through JSON", () => {
    const value = spec(...everyLayout);
    expect(codeExplainerSpecIssues(value)).toEqual([]);
    expect(validateCodeExplainerSpec(JSON.parse(JSON.stringify(value)))).toBe(true);
  });

  test("names the language it is told in, with a tag that a browser knows", () => {
    for (const language of ["fr", "pt-BR", "zh-Hant-TW"]) expect(codeExplainerSpecIssues({ ...spec(everyLayout[0]!), language })).toEqual([]);
    for (const language of ["French", "fr_FR", "", 'fr" onload="', 7]) {
      expect(codeExplainerSpecIssues({ ...spec(everyLayout[0]!), language })).toEqual(["language must be a language tag, such as fr or pt-BR."]);
    }
  });

  const rejected: Array<[string, (value: any) => void, string]> = [
    ["an unknown version", (value) => { value.version = 2; }, "version must be 1."],
    ["markup smuggled in as a new field", (value) => { value.scenes[0].html = "<script>alert(1)</script>"; }, 'scenes[0] has an unknown field "html".'],
    ["a prototype key", (value) => { value.scenes[0] = JSON.parse(JSON.stringify(value.scenes[0]).replace("{", '{"__proto__":{"a":1},')); }, 'scenes[0] has an unknown field "__proto__".'],
    ["a file that is not bundled", (value) => { value.scenes[2].layout.path = "src/ghost.ts"; }, 'scenes[2].layout names "src/ghost.ts", which is not in files.'],
    ["lines past the end of the file", (value) => { value.scenes[2].layout.endLine = 140; }, 'scenes[2].layout asks for lines 105-140 of "src/server.ts", but files only has lines 101-120.'],
    ["lines before an excerpt starts", (value) => { value.scenes[2].layout.startLine = 90; }, 'scenes[2].layout asks for lines 90-118 of "src/server.ts", but files only has lines 101-120.'],
    ["an old version that was not bundled", (value) => { value.scenes[2].layout.revision = "before"; }, 'scenes[2].layout names "src/server.ts", which is not in files with revision "before".'],
    ["a highlight outside the window", (value) => { value.scenes[2].layout.steps[1].highlight[0].startLine = 101; }, "scenes[2].layout.steps[1].highlight[0] is lines 101-107, outside the window (lines 105-118)."],
    ["a backwards range", (value) => { value.scenes[2].layout.startLine = 119; }, "scenes[2].layout needs whole numbers startLine and endLine, counted from 1, with endLine not before startLine."],
    ["fractional lines", (value) => { value.scenes[2].layout.startLine = 105.5; }, "scenes[2].layout needs whole numbers"],
    ["a cue nobody says", (value) => { value.scenes[2].layout.steps[1].cue = "the database"; }, 'scenes[2].layout.steps[1].cue "the database" does not appear in the scene\'s narration.'],
    ["cues out of order", (value) => { value.scenes[1].layout.steps[0].cue = "server answers"; }, 'scenes[1].layout.steps[1].cue "the server" is spoken before the previous step\'s cue'],
    ["a diff with nothing to compare", (value) => { delete value.scenes[4].layout.before; delete value.scenes[4].layout.after; }, "scenes[4].layout needs lines to show: before, after or both."],
    ["a diff step on a side that is not shown", (value) => { delete value.scenes[4].layout.before; }, "scenes[4].layout.steps[0].before points at lines the diff does not show."],
    ["an edge to nowhere", (value) => { value.scenes[5].layout.edges[0].to = "moon"; }, 'scenes[5].layout.edges[0].to names "moon", which is not a node.'],
    ["an edge that loops on its node", (value) => { value.scenes[5].layout.edges[0].to = "gate"; }, "scenes[5].layout.edges[0] starts and ends at the same node."],
    ["a symbol the file does not contain", (value) => { value.scenes[5].layout.nodes[0].symbol = "permit"; }, 'scenes[5].layout.nodes[0].symbol "permit" does not appear in the bundled source of "src/gate.ts".'],
    ["a step that lights an unknown edge", (value) => { value.scenes[5].layout.steps[1].edges[1] = "z"; }, 'scenes[5].layout.steps[1].edges[1] names "z", which is not in the diagram.'],
    ["a tree path nobody listed", (value) => { value.scenes[1].layout.steps[0].paths[0] = "src/ghost.ts"; }, 'scenes[1].layout.steps[0].paths[0] names "src/ghost.ts", which is not in files or paths.'],
    ["a tree path outside the shown directory", (value) => { value.scenes[1].layout.steps[0].paths[0] = "README.md"; }, 'scenes[1].layout.steps[0].paths[0] is outside the shown directory "src".'],
    ["a path that climbs out of the repository", (value) => { value.files[0].path = "../../etc/passwd"; }, "files[0].path must be a path relative to the repository root"],
    ["an absolute path", (value) => { value.paths[0] = "/etc/passwd"; }, "paths[0] must be a path relative to the repository root"],
    ["a script address for the repository", (value) => { value.repo = { name: "x", url: "javascript:alert(1)" }; }, "repo.url must be an https address."],
    ["excerpts that disagree about a line", (value) => { value.files.push({ path: "src/server.ts", language: "typescript", source: "a\nb", startLine: 120 }); }, 'files[3] gives line 120 of "src/server.ts" a different text than another entry does.'],
    ["a binary file", (value) => { value.files[1].source = "PNG\u0000"; }, "files[1].source is not a text file."],
    ["text with hidden direction controls", (value) => { value.scenes[0].title = "gate\u202eetag"; }, "scenes[0].title contains characters that cannot be shown."],
    ["a box on a map that is listed twice", (value) => { value.scenes[8].layout.whole.rows[1][1].id = "app/api"; }, 'scenes[8].layout.whole.rows[1][1].id repeats "app/api".'],
    ["a link to another level of a map", (value) => { value.scenes[8].layout.whole.links[0].to = "app/api"; }, 'scenes[8].layout.whole.links[0].to names "app/api", which is not a box on this level.'],
    ["a way into a box with nothing inside", (value) => { value.scenes[8].layout.steps[1].into = "core"; }, 'scenes[8].layout.steps[1].into names "core", which is not a box with something inside.'],
    ["a box to light that is on another level", (value) => { value.scenes[8].layout.steps[2].boxes[0] = "core"; }, 'scenes[8].layout.steps[2].boxes[0] names "core", which is not inside "app".'],
    ["a box to light that was never drawn", (value) => { value.scenes[8].layout.steps[3].boxes[1] = "test"; }, 'scenes[8].layout.steps[3].boxes[1] names "test", which is not on the first level.'],
    ["repeated scene ids", (value) => { value.scenes[1].id = "scene-0"; }, 'scenes[1].id repeats "scene-0".'],
    ["an id that is not text", (value) => { value.scenes[1].id = 1; }, "scenes[1].id must be text."],
    ["an unknown layout", (value) => { value.scenes[0].layout = { type: "iframe", src: "https://example.com" }; }, "scenes[0].layout needs a type: title, map, tree, code, diff, flow, split, recap."],
    ["no scenes", (value) => { value.scenes = []; }, "scenes needs at least 1 entry."],
    ["narration without words", (value) => { value.scenes[0].narration = "… — !"; }, "scenes[0].narration has no words to say."],
    ["a list with a hole in it", (value) => { value.scenes = [value.scenes[0], , value.scenes[1]]; }, "scenes has an empty entry."],
  ];
  for (const [name, change, message] of rejected) {
    test(`rejects ${name}`, () => {
      const value = structuredClone(spec(...everyLayout));
      change(value);
      expect(codeExplainerSpecIssues(value).join("\n")).toContain(message);
      expect(validateCodeExplainerSpec(value)).toBe(false);
    });
  }

  test("enforces size limits before it looks inside", () => {
    const limits = CODE_EXPLAINER_LIMITS;
    const issues = (change: (value: any) => void) => {
      const value = structuredClone(spec(...everyLayout));
      change(value);
      return codeExplainerSpecIssues(value).join("\n");
    };
    expect(issues((value) => { value.scenes = Array.from({ length: limits.scenes + 1 }, (_, index) => ({ ...value.scenes[0], id: `s${index}` })); })).toContain(`the limit is ${limits.scenes}`);
    expect(issues((value) => { value.files[0].source = "x".repeat(limits.fileCharacters + 1); })).toContain("Bundle an excerpt with startLine instead.");
    expect(issues((value) => { value.scenes[0].narration = "word ".repeat(400); })).toContain(`the limit is ${limits.narration}`);
    expect(issues((value) => { value.scenes = Array.from({ length: 12 }, (_, index) => ({ ...value.scenes[0], id: `s${index}`, narration: "word ".repeat(170) })); })).toContain("of narration in total");
    expect(issues((value) => {
      value.files[0].source = numbered(200);
      value.scenes[6].layout.code = { path: "src/gate.ts", startLine: 1, endLine: 200 };
    })).toContain(`shows 200 lines; the limit is ${limits.windowLines}.`);
  });

  test("a map has as much on it as a viewer can take in, and no more", () => {
    const { mapBoxes, mapDepth, mapTotal } = CODE_EXPLAINER_LIMITS;
    const issues = (level: CodeExplainerMapLevel) => codeExplainerSpecIssues(spec({ type: "map", name: "gatehouse", whole: level, steps: [{}] }));
    const row = (name: string, count: number, inside?: (id: string) => CodeExplainerMapLevel) =>
      Array.from({ length: count }, (_, index) => ({ id: `${name}.${index}`, label: "part", ...(inside ? { inside: inside(`${name}.${index}`) } : {}) }));
    expect(issues({ rows: [row("a", mapBoxes / 2), row("b", mapBoxes / 2)] })).toEqual([]);
    expect(issues({ rows: [row("a", mapBoxes / 2), row("b", mapBoxes / 2 + 1)] })).toEqual([`scenes[0].layout.whole.rows hold ${mapBoxes + 1} boxes; the limit is ${mapBoxes}.`]);
    const nested = (id: string, depth: number): CodeExplainerMapLevel => ({ rows: [row(id, 1, depth > 1 ? (own) => nested(own, depth - 1) : undefined)] });
    expect(issues(nested("a", mapDepth))).toEqual([]);
    expect(issues(nested("a", mapDepth + 1)).join()).toContain(`is more than ${mapDepth} boxes deep.`);
    expect(issues({ rows: [row("a", mapBoxes, (one) => ({ rows: [row(one, mapBoxes, (two) => ({ rows: [row(two, mapBoxes)] }))] }))] }).join()).toContain(`the limit is ${mapTotal}.`);
    const endless: CodeExplainerMapLevel = { rows: [] };
    endless.rows.push(Array.from({ length: mapBoxes }, (_, index) => ({ id: `${index}`, label: "part", inside: endless })));
    expect(issues(endless).length).toBeGreaterThan(0);
  });

  test("reports a bounded number of short issues for hopeless input", () => {
    for (const value of [null, 7, "spec", [], new Date(0), { version: 1 }]) expect(validateCodeExplainerSpec(value)).toBe(false);
    const value: any = spec(...everyLayout);
    value.scenes = Array.from({ length: 24 }, () => ({ ["k".repeat(5_000)]: 1 }));
    const issues = codeExplainerSpecIssues(value);
    expect(issues.length).toBeLessThanOrEqual(24);
    expect(Math.max(...issues.map((issue) => issue.length))).toBeLessThan(400);
  });
});

describe("code explainer outline", () => {
  const outline = (): CodeExplainerOutline => ({
    title: "How a request gets in", kind: "tour", repo: { name: "example", url: "https://example.com/repo", commit: "abc1234" },
    steps: [
      { title: "The gate", why: "Every path is checked here.", path: "src/gate.ts", startLine: 1, endLine: 41, symbols: ["allow"], focus: [{ startLine: 41, endLine: 41, note: "Runs first." }], edges: [{ to: "src/server.ts", label: "allowed", line: 41 }] },
      { id: "answer", title: "The answer", why: "Only then does it read.", path: "src/server.ts", startLine: 101, endLine: 110, before: { path: "src/gate.ts", startLine: 1, endLine: 10 } },
    ],
    check: { question: "What runs first?" },
  });

  test("accepts steps whose lines are bundled", () => {
    expect(codeExplainerOutlineIssues(outline(), files())).toEqual([]);
    expect(validateCodeExplainerOutline(outline(), files())).toBe(true);
  });

  test("accepts excerpts that overlap, and ids minted from paths", () => {
    const value = outline();
    value.steps[1]!.id = "entry:docs/Première étape/[...path].ts#listen";
    const overlapping = [...files(), { path: "src/server.ts", language: "typescript", source: numbered(20).split("\n").slice(15).join("\n"), startLine: 116 }];
    expect(codeExplainerOutlineIssues(value, overlapping)).toEqual([]);
  });

  test("a removed step reads its own lines from the old side", () => {
    const value = outline();
    value.steps = [{ title: "Gone", why: "It is no longer needed.", path: "src/gate.ts", startLine: 20, endLine: 30, change: "removed" }];
    expect(codeExplainerOutlineIssues(value, files())).toEqual([]);
    value.steps[0]!.endLine = 35;
    expect(codeExplainerOutlineIssues(value, files())).toEqual(['steps[0] asks for lines 20-35 of "src/gate.ts", but files with revision "before" only has lines 1-30.']);
  });

  test("says what happened to whole files, visited or not", () => {
    const value = outline();
    value.kind = "change";
    value.paths = ["src/old.ts"];
    value.marks = [{ path: "src/gate.ts", change: "changed" }, { path: "src/old.ts", change: "removed" }];
    expect(codeExplainerOutlineIssues(value, files())).toEqual([]);
    value.marks = [{ path: "src/ghost.ts", change: "added" }, { path: "src/old.ts", change: "renamed" as "removed" }, { path: "src/old.ts", change: "added" }];
    expect(codeExplainerOutlineIssues(value, files())).toEqual([
      'marks[0].path names "src/ghost.ts", which is not in files or paths.',
      "marks[1].change must be added, changed, removed.",
      'marks[2] marks "src/old.ts" twice.',
    ]);
  });

  test("takes an opening and a length worth watching", () => {
    const value = outline();
    expect(codeExplainerOutlineIssues({ ...value, opening: "We are in `src`.", seconds: 90 }, files())).toEqual([]);
    expect(codeExplainerOutlineIssues({ ...value, opening: " ", seconds: 5 }, files())).toEqual(["opening must be text.", "seconds must be a number of seconds from 30 to 600."]);
    expect(codeExplainerOutlineIssues({ ...value, seconds: Number.NaN }, files())).toEqual(["seconds must be a number of seconds from 30 to 600."]);
  });

  test("takes a map of the repository to open on", () => {
    const value = outline();
    expect(codeExplainerOutlineIssues({ ...value, map: { name: "gatehouse", whole, into: "app", boxes: ["app/api"] } }, files())).toEqual([]);
    expect(codeExplainerOutlineIssues({ ...value, map: { name: "gatehouse", whole, boxes: ["core", "app"] } }, files())).toEqual([]);
    expect(codeExplainerOutlineIssues({ ...value, map: { name: "gatehouse", whole, into: "core", boxes: [] } }, files())).toEqual(['map.into names "core", which is not a box with something inside.']);
    expect(codeExplainerOutlineIssues({ ...value, map: { name: "gatehouse", whole, boxes: ["app/api"] } }, files())).toEqual(['map.boxes[0] names "app/api", which is not on the first level.']);
    expect(codeExplainerOutlineIssues({ ...value, map: { whole } } as unknown, files())).toEqual(["map.name must be text.", "map.boxes must be a list."]);
  });

  test("rejects steps that point outside the sources", () => {
    const value: any = outline();
    value.steps[0].endLine = 60;
    value.steps[1].focus = [{ startLine: 90, endLine: 95 }];
    value.steps[1].symbols = [""];
    value.steps[1].edges = [{ to: "x".repeat(CODE_EXPLAINER_LIMITS.id + 1), line: 0 }];
    expect(codeExplainerOutlineIssues(value, files())).toEqual([
      'steps[0] asks for lines 1-60 of "src/gate.ts", but files only has lines 1-41.',
      "steps[1].focus[0] is lines 90-95, outside the step (lines 101-110).",
      "steps[1].symbols[0] must be text.",
      "steps[1].edges[0].to has 401 characters; the limit is 400.",
      "steps[1].edges[0].line must be a whole number, counted from 1.",
    ]);
  });
});

test("a tutor may make a film only when the learner asks to see motion", () => {
  const turn = { learnerMessage: "Make me a video of how this file works.", conversation: [], learnerEvidence: [], availableTools: ["code_explainer"], toolResults: [], sources: [], assessment: "none", improvementRuns: 0, domain: "coding" } as const satisfies TeachingPolicyTurn;
  const { questions } = teachingPolicyDecisionRequest(turn);
  const allowed = (motion: number) => projectTeachingPolicyDecision(turn, { ok: true, response: {
    backend: { backend: "fixture", model: "fixture-v1", calibrationSha256: null },
    answers: Object.fromEntries(Object.keys(questions).map((id) => [id, { type: "noul", noul: id === "motion_requested" ? motion : 0.01 }])),
  } }).allowedTools;
  expect(allowed(0.95)).toEqual(["code_explainer"]);
  expect(allowed(0.3)).toEqual([]);
});

describe("narration words and source lines", () => {
  test("cues match whole words, whatever their case and punctuation", () => {
    const narration = "First the gate opens. Then `the gate` closes — for good.";
    expect(codeExplainerWords(narration).map((word) => narration.slice(word.start, word.end))).toEqual(["First", "the", "gate", "opens.", "Then", "`the", "gate`", "closes", "for", "good."]);
    expect(findCodeExplainerCue(narration, "The gate")).toBe(1);
    expect(findCodeExplainerCue(narration, "the gate", 2)).toBe(5);
    expect(findCodeExplainerCue(narration, "gate clos")).toBe(-1);
    expect(findCodeExplainerCue(narration, "—")).toBe(-1);
  });

  test("scripts without spaces still have words to time", () => {
    expect(codeExplainerWords("門を開く。done").map((word) => word.text)).toEqual(["門", "を", "開", "く", "。done"]);
  });

  test("line numbers match an editor's", () => {
    expect(codeExplainerSourceLines("a\r\nb\n")).toEqual(["a", "b"]);
    expect(codeExplainerSourceLines("a\n\n")).toEqual(["a", ""]);
    expect(findCodeExplainerFile(files(), { path: "src/server.ts", startLine: 120, endLine: 120 })?.startLine).toBe(101);
    expect(findCodeExplainerFile(files(), { path: "src/server.ts", startLine: 120, endLine: 121 })).toBeUndefined();
  });
});
