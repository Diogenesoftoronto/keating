/** What a declaration refers to: the calls that tours and questions are built on, in the forms different languages give them. */
import { describe, expect, test } from "bun:test";
import { analyseText } from "../shared/codebase/analyse/index.js";
import { buildCodebaseIndex } from "../shared/codebase/build.js";
import { projectOf } from "../shared/codebase/project.js";
import { createMemorySource } from "../shared/codebase/source.js";

/** What a declaration refers to, as "calls find 12". */
async function references(files: Record<string, string>, path: string, name: string): Promise<string[]> {
  const { index, files: texts } = await buildCodebaseIndex(createMemorySource({ files, name: "sample" }));
  const project = projectOf(index, texts);
  const file = project.at(path)!;
  const symbol = project.symbols(file).find((one) => one.name === name)!;
  return project.references(file, symbol).filter(({ certain }) => certain).map(({ how, to, line }) => `${how} ${to.symbol.parent ? `${to.symbol.parent}.` : ""}${to.symbol.name} ${line}`);
}

describe("what a declaration refers to", () => {
  test("a component drawn in markup is rendered, and a type between angle brackets is not", async () => {
    const files = {
      "panel.tsx": "export function Panel({ title }: { title: string }) {\n  const text = title.trim();\n  return <p>{text}</p>;\n}\nexport class Frame {\n  render() { return null; }\n}\nexport interface Row { id: number }\n",
      "app.tsx": "import { Panel, Frame, type Row } from \"./panel\";\n\nexport function App({ rows }: { rows: Row[] }) {\n  const known = new Map<string, Row>();\n  const frames: Array<Frame> = [];\n  return (\n    <Frame>\n      {rows.map((row) => <Panel title={String(row.id)} />)}\n      {known.size + frames.length}\n    </Frame>\n  );\n}\n",
    };
    expect(await references(files, "app.tsx", "App")).toEqual(["uses Row 3", "uses Row 4", "uses Frame 5", "renders Frame 7", "renders Panel 8", "uses Frame 10"]);
  });

  test("the first bracket of a value is a call, so what stands in it is used", async () => {
    const files = { "app.js": "const routes = [\"/\"];\nconst home = () => {\n  const page = \"home\";\n  return page;\n};\nconst router = createRouter({ routes, home });\n\nfunction start(home) {\n  return home(router);\n}\n" };
    expect(await references(files, "app.js", "router")).toEqual(["uses routes 6", "uses home 6"]);
    // A parameter hides the function of the same name.
    expect(await references(files, "app.js", "start")).toEqual(["uses router 9"]);
  });

  test("Go calls through a field of the receiver, and names beyond those an edge keeps", async () => {
    const constants = Array.from({ length: 9 }, (_, at) => `const mode${at} = ${at}\n`).join("");
    const files = {
      "go.mod": "module example.org/mux\n\ngo 1.22\n",
      "tree.go": `package mux\n\n${constants}\ntype node struct {\n\tsize int\n}\n\nfunc (n *node) insert(path string) int {\n\tn.size += len(path)\n\treturn n.size\n}\n`,
      "mux.go": `package mux\n\ntype Mux struct {\n\ttree *node\n}\n\nfunc (mx *Mux) handle(path string) int {\n\tif len(path) > ${Array.from({ length: 9 }, (_, at) => `mode${at}`).join("+")} {\n\t\treturn 0\n\t}\n\treturn mx.tree.insert(path)\n}\n`,
    };
    expect((await references(files, "mux.go", "handle")).at(-1)).toBe("calls node.insert 11");
  });

  test("a method called on an object made right there", async () => {
    const files = {
      "Cargo.toml": "[package]\nname = \"walk\"\nversion = \"0.1.0\"\n",
      "src/main.rs": "mod walk;\nuse crate::walk::Walker;\n\nfn main() {\n    let count = Walker::new(3).run();\n    println!(\"{}\", count);\n}\n",
      "src/walk.rs": "pub struct Walker {\n    depth: usize,\n}\n\nimpl Walker {\n    pub fn new(depth: usize) -> Self {\n        Self { depth }\n    }\n\n    pub fn run(&self) -> usize {\n        self.depth\n    }\n}\n",
    };
    expect(await references(files, "src/main.rs", "main")).toContain("calls Walker.run 5");
    const python = { "walk.py": "class Walker:\n    def __init__(self, depth):\n        self.depth = depth\n\n    def run(self):\n        return self.depth\n\n\ndef main():\n    return Walker(3).run()\n" };
    expect(await references(python, "walk.py", "main")).toContain("calls Walker.run 10");
  });

  test("a method written in another file than its class", async () => {
    const files = {
      "db.h": "#ifndef DB_H\n#define DB_H\nclass Store {\n public:\n  int Recover(int count);\n private:\n  int size_;\n};\n#endif\n",
      "db.cc": "#include \"db.h\"\n\nint Store::Recover(int count) {\n  size_ = count;\n  return size_;\n}\n",
      "main.cc": "#include \"db.h\"\n\nint main() {\n  Store* store = new Store();\n  int size = store->Recover(3);\n  return size;\n}\n",
    };
    expect(await references(files, "main.cc", "main")).toEqual(["uses Store 4", "creates Store 4", "calls Store.Recover 5"]);
  });
});

test("a comment that the index cut is read on to the end of its paragraph, and no further", async () => {
  const long = "Reads every row of the file it is given, one after another and from the top to the bottom, keeps those whose first field holds a number that is greater than the limit set by the caller, leaves out the rest";
  for (const after of [" *\n * And then something else.", " * @example read('a')", " * ```js\n * read('a')\n * ```", " */\nexport const LIMIT = 3;\n/**"]) {
    const text = `/**\n * ${long},\n * and gives them back as a list.\n${after}\n */\nexport function read(path) {\n  return [path];\n}\n`;
    const isApart = after.includes("LIMIT");
    const { index, files } = await buildCodebaseIndex(createMemorySource({ files: { "read.js": text }, name: "sample" }));
    const project = projectOf(index, files);
    const symbol = project.symbols(0).find(({ name }) => name === (isApart ? "LIMIT" : "read"))!;
    expect(symbol.doc).toEndWith("…");
    expect(project.doc(0, symbol)).toBe(`${long}, and gives them back as a list.`);
  }
});

test("an import whose address is written as a URL names what is taken from it, not the address", () => {
  const { facts } = analyseText("start.mjs", [
    "const { hand } = await import(new URL(\"./hand.js\", import.meta.url).href);",
    "await import(new URL(\"./main.js\", import.meta.url).href);",
    "const worker = new Worker(new URL(\"./worker.js\", import.meta.url).href);",
    "const run = (await import(\"./run.js\")).run;", "",
  ].join("\n"));
  expect(facts.imports.map(({ specifier, names, deferred }) => [specifier, names.map(({ name }) => name), deferred === true])).toEqual([
    ["./hand.js", ["hand"], true], ["./main.js", [], true], ["./worker.js", [], false], ["./run.js", ["run"], true],
  ]);
});
