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

  test("a private method is the one of the class these lines are in, whatever stands before the dot", async () => {
    const files = { "client.js": "export class Other {\n  #run() {\n    return 1;\n  }\n}\n\nexport class Client {\n  #tries = 0;\n\n  static create(input) {\n    const client = new Client();\n    return client.#run(input);\n  }\n\n  #run(input) {\n    this.#tries += 1;\n    return input;\n  }\n}\n" };
    expect(await references(files, "client.js", "create")).toEqual(["creates Client 11", "calls Client.#run 12"]);
  });

  test("what Rust takes out of an enum has the type that its variant holds", async () => {
    const files = {
      "Cargo.toml": "[package]\nname = \"tool\"\nversion = \"0.1.0\"\n",
      // Nothing in the project says what `parse` gives back: a macro writes it.
      "src/main.rs": "mod args;\nuse args::Args;\n\nfn main() {\n    let args = Args::parse();\n    args.run();\n}\n",
      "src/args.rs": "use clap::Parser;\n\n#[derive(Parser)]\npub struct Args {\n    command: Command,\n}\n\npub enum Command {\n    Add(AddArgs),\n    Drop(Box<DropArgs>),\n}\n\nimpl Args {\n    pub fn run(&self) -> usize {\n        match &self.command {\n            Command::Add(x) => x.run(),\n            Command::Drop(x) if true => x.run(),\n        }\n    }\n}\n\npub struct AddArgs {}\n\nimpl AddArgs {\n    pub fn run(&self) -> usize { 1 }\n}\n\npub struct DropArgs {}\n\nimpl DropArgs {\n    pub fn run(&self) -> usize { 2 }\n}\n",
    };
    expect(await references(files, "src/main.rs", "main")).toContain("calls Args.run 6");
    expect((await references(files, "src/args.rs", "run")).filter((one) => one.startsWith("calls"))).toEqual(["calls AddArgs.run 16", "calls DropArgs.run 17"]);
  });

  test("a field is not the method of the same name, and a type that is handed back or taken apart is not made", async () => {
    const rust = {
      "Cargo.toml": "[package]\nname = \"lex\"\nversion = \"0.1.0\"\n",
      "src/lib.rs": "pub struct Token {\n    pub text: String,\n}\n\npub struct Builder {\n    text: String,\n    last: Token,\n}\n\nimpl Builder {\n    pub fn text(mut self, text: String) -> Self {\n        self.text = text;\n        self\n    }\n\n    pub fn last(&self) -> &Token {\n        &self.last\n    }\n\n    pub fn size(&self, other: Token) -> usize {\n        let Token { text } = other;\n        self.text.len() + text.len() + self.last().text.len()\n    }\n\n    pub fn build(self) -> Token {\n        Token { text: self.text }\n    }\n}\n",
    };
    expect(await references(rust, "src/lib.rs", "build")).toEqual(["uses Token 26"]);
    expect(await references(rust, "src/lib.rs", "last")).toEqual(["uses Token 16"]);
    expect(await references(rust, "src/lib.rs", "size")).toEqual(["calls Builder.last 22"]);
    const java = { "Account.java": "public class Account {\n    private String name;\n    public String name() { return name; }\n    public String title() {\n        return this.name + name();\n    }\n}\n" };
    expect(await references(java, "Account.java", "title")).toEqual(["calls Account.name 5"]);
    const python = { "job.py": "class Job:\n    def __init__(self, path):\n        self.path = path\n\n    def path(self):\n        return 1\n\n    @property\n    def size(self):\n        return 2\n\n    def run(self):\n        return self.path, self.size\n" };
    expect(await references(python, "job.py", "run")).toEqual(["uses Job.size 13"]);
  });

  test("a letter that stands for a type means what the type has to be", async () => {
    const rust = { "Cargo.toml": "[package]\nname = \"work\"\nversion = \"0.1.0\"\n", "src/lib.rs": "pub trait Worker {\n    fn work(&mut self) -> usize;\n}\n\npub fn start<W: Worker>(mut worker: W) -> usize {\n    worker.work()\n}\n" };
    expect(await references(rust, "src/lib.rs", "start")).toContain("calls Worker.work 6");
    const script = { "shape.ts": "export abstract class Shape {\n  abstract area(): number;\n  twice(): number {\n    return this.area() * 2;\n  }\n}\n\nexport function total<T extends Shape>(shape: T): number {\n  return shape.twice();\n}\n" };
    expect(await references(script, "shape.ts", "total")).toContain("calls Shape.twice 9");
  });
});

describe("a method called on a field or a variable", () => {
  const calls = async (files: Record<string, string>, path: string, name: string) => (await references(files, path, name)).filter((one) => one.startsWith("calls"));

  test("a field that is named without `this`", async () => {
    const store = "class Store {\n    int read() { return 1; }\n}\n";
    const java = { "Store.java": `public ${store}`, "Other.java": "public class Other {\n    int read() { return 2; }\n}\n" };
    const job = (body: string, fields = "    private final Store store;\n") => ({ ...java, "Job.java": `public class Job {\n${fields}\n    int run(Other[] others) {\n${body}\n    }\n\n    int late(Other store) { return 3; }\n}\n` });
    expect(await calls(job("        return store.read();"), "Job.java", "run")).toEqual(["calls Store.read 5"]);
    expect(await calls(job("        return store.read();", "    private Store store = new Store();\n"), "Job.java", "run")).toEqual(["calls Store.read 5"]);
    // A name that the method gives a meaning of its own hides the field.
    for (const body of [
      "        Other store = others[0];\n        return store.read();", "        for (Other store : others) store.read();\n        return 1;",
      "        java.util.List.of(others).forEach(store -> store.read());\n        return 1;", "        if (others[0] instanceof Other store) return store.read();\n        return 1;",
    ]) expect((await calls(job(body), "Job.java", "run")).filter((one) => one.includes("Store.read")), body).toEqual([]);
    expect(await calls(job("        return store.read();", "    private java.util.List<Store> store;\n"), "Job.java", "run")).toEqual([]);
    // Nothing here says what the class above holds.
    expect(await calls(job("        return store.read();", ""), "Job.java", "run")).toEqual([]);

    expect(await calls({ "Store.kt": "class Store {\n    fun read(): Int { return 1 }\n}\n", "Job.kt": "class Job(private val store: Store, spare: Store) {\n    fun run(): Int {\n        return store.read()\n    }\n    fun rest(): Int {\n        return spare.read()\n    }\n    fun each(all: List<Int>) {\n        all.forEach { store -> store.read() }\n    }\n}\n" }, "Job.kt", "run")).toEqual(["calls Store.read 3"]);
    expect(await calls({ "Store.cs": "public class Store {\n    public int Read() { return 1; }\n}\n", "Job.cs": "public class Job {\n    private readonly Store _store;\n    public Job(Store store) { _store = store; }\n    public int Run() {\n        return _store.Read();\n    }\n}\n" }, "Job.cs", "Run")).toEqual(["calls Store.Read 5"]);
    expect(await calls({ "Store.swift": "class Store {\n    func read() -> Int { return 1 }\n}\n", "Job.swift": "class Job {\n    private let store: Store\n    init(store: Store) { self.store = store }\n    func run() -> Int {\n        return store.read()\n    }\n}\n" }, "Job.swift", "run")).toEqual(["calls Store.read 5"]);
    expect(await calls({
      "store.h": "class Store {\n public:\n  int Read();\n};\n", "store.cc": "#include \"store.h\"\nint Store::Read() {\n  return 1;\n}\n",
      "job.h": "#include \"store.h\"\nclass Job {\n public:\n  int Run();\n private:\n  Store* store_;\n};\n", "job.cc": "#include \"job.h\"\nint Job::Run() {\n  return store_->Read();\n}\n",
    }, "job.cc", "Run")).toEqual(["calls Store.Read 3"]);
  });

  test("a field in PHP, by the type it is declared with", async () => {
    const job = (field: string) => ({
      "Store.php": "<?php\nclass Store {\n    public function read() { return 1; }\n}\n",
      "Job.php": `<?php\nclass Job {\n    ${field}\n    public function run() {\n        return $this->store->read() + $this->own();\n    }\n    public function own() { return 2; }\n}\n`,
    });
    for (const field of ["private Store $store;", "private readonly ?Store $store;", "public function __construct(private readonly Store $store, int $size) {}"]) expect(await calls(job(field), "Job.php", "run"), field).toEqual(["calls Store.read 5", "calls Job.own 5"]);
    for (const field of ["private $store;", "private array $store;", "private Store|array $store;", "public function __construct(Store $store) {}"]) expect(await calls(job(field), "Job.php", "run"), field).toEqual(["calls Job.own 5"]);
  });

  test("a variable in Ruby, where every line that sets it makes the same thing", async () => {
    const store = { "store.rb": "class Store\n  def read\n    1\n  end\nend\nclass Other\n  def read\n    2\n  end\nend\n" };
    const run = (setting: string, body: string) => calls({ ...store, "job.rb": `require_relative "store"\nclass Job\n  def initialize(given)\n    ${setting}\n  end\n  def run(all)\n    ${body}\n  end\nend\n` }, "job.rb", "run");
    expect(await run("@store = Store.new", "@store.read")).toEqual(["calls Store.read 7"]);
    expect(await run("@store ||= Store.new(given) if given", "@store.read + 1")).toEqual(["calls Store.read 7"]);
    expect(await run("@size = 1", "store = Store.new; store.read")).toEqual([]);
    expect(await run("@size = 1", "store = Store.new\n    store.read")).toEqual(["calls Store.read 8"]);
    for (const setting of ["@store = given", "@store = Store.new.read", "@store = Store.new\n    @store = Other.new", "@store, @size = given", "@store = Store.new\n  end\n  attr_accessor :store\n  def one"]) expect(await run(setting, "@store.read"), setting).toEqual([]);
    for (const body of ["all.each { |store| store.read }", "store = all.first\n    store.read", "store = Store.new\n    store = all.first if all\n    store.read"]) expect(await run("@store = Store.new", body), body).toEqual([]);
    // Giving a value is no call.
    expect(await run("@store = Store.new", "@store.read = 3")).toEqual([]);
  });

  test("what a trait or an interface promises", async () => {
    const rust = {
      "Cargo.toml": "[package]\nname = \"work\"\nversion = \"0.1.0\"\n",
      "src/lib.rs": "pub trait Worker {\n    fn work(&self) -> usize;\n    fn clone(&self) -> usize;\n}\n\npub struct Pool {\n    one: Box<dyn Worker>,\n    all: Vec<Box<dyn Worker>>,\n}\n\npub fn lent(worker: &dyn Worker) -> usize {\n    worker.work()\n}\n\npub fn given(worker: impl Worker) -> usize {\n    worker.work()\n}\n\npub fn held(worker: std::sync::Arc<dyn Worker + Send>) -> usize {\n    worker.clone();\n    worker.work()\n}\n\nimpl Pool {\n    pub fn go(&self) -> usize {\n        self.one.work()\n    }\n    pub fn many(&self) -> usize {\n        self.all.work()\n    }\n}\n",
    };
    expect(await calls(rust, "src/lib.rs", "lent")).toEqual(["calls Worker.work 12"]);
    expect(await calls(rust, "src/lib.rs", "given")).toEqual(["calls Worker.work 16"]);
    expect(await calls(rust, "src/lib.rs", "go")).toEqual(["calls Worker.work 26"]);
    // An `Arc` answers `clone` itself, and a list does not work.
    expect(await calls(rust, "src/lib.rs", "held")).toEqual(["calls Worker.work 21"]);
    expect(await calls(rust, "src/lib.rs", "many")).toEqual([]);
    const script = { "store.ts": "export interface Store {\n  /** Reads one row. */\n  read(key: string): string;\n  read(key: number): string;\n  size: number;\n}\n\nexport function copy(from: Store, to: { store: Store }) {\n  return from.read(\"a\") + from.size;\n}\n" };
    expect(await references(script, "store.ts", "copy")).toEqual(["uses Store 8", "uses Store 8", "calls Store.read 9"]);
    const go = { "go.mod": "module example.org/store\n", "store.go": "package store\n\ntype Store interface {\n\t// Read gives one row.\n\tRead(key string) string\n}\n\ntype Job struct {\n\tstore Store\n}\n\nfunc (j *Job) Run() string {\n\treturn j.store.Read(\"a\")\n}\n" };
    expect(await calls(go, "store.go", "Run")).toEqual(["calls Store.Read 13"]);
  });
});

test("who keeps the promises of a type: classes that name it in their head, and Rust's blocks for it", async () => {
  const keepers = async (files: Record<string, string>, path: string, name: string) => {
    const { index, files: texts } = await buildCodebaseIndex(createMemorySource({ files, name: "sample" }));
    const project = projectOf(index, texts);
    const file = project.at(path)!;
    return project.implementers(file, project.symbols(file).find((one) => one.name === name)!).map(({ file: at, symbol }) => `${index.files[at]!.path} ${symbol.parent ? `${symbol.parent}.` : ""}${symbol.name}`);
  };
  expect(await keepers({
    "store.ts": "export interface Store {\n  read(): string;\n}\n",
    "disk.ts": "import type { Store } from \"./store\";\n\nexport class Disk\n  implements Store {\n  read() { return \"disk\"; }\n}\n\n/** Takes a Store, and is none. */\nexport class Cache {\n  constructor(private readonly store: Store) {}\n}\n",
    "other.ts": "export class Store {}\nexport class Mine extends Store {}\n",
  }, "store.ts", "Store")).toEqual(["disk.ts Disk"]);
  expect(await keepers({
    "Cargo.toml": "[package]\nname = \"work\"\nversion = \"0.1.0\"\n",
    "src/lib.rs": "mod queue;\n\npub trait Worker {\n    fn work(&mut self) -> usize;\n}\n\npub struct Idle;\n\nimpl Worker for Idle {\n    fn work(&mut self) -> usize { 0 }\n}\n",
    "src/queue.rs": "use crate::Worker;\n\npub struct Queue {\n    size: usize,\n}\n\nimpl Queue {\n    pub fn grow(&mut self) { self.size += 1; }\n}\n\nimpl Worker for Queue {\n    fn work(&mut self) -> usize {\n        self.size\n    }\n}\n",
  }, "src/lib.rs", "Worker")).toEqual(["src/lib.rs Idle.work", "src/queue.rs Queue.work"]);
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

test("a remark in the code is not taken for what a function is for", async () => {
  const purposes = async (path: string, comments: readonly string[], head = (at: number) => `export function part${at}(row) {\n  return row;\n}\n`) => {
    const { index, files } = await buildCodebaseIndex(createMemorySource({ files: { [path]: comments.map((comment, at) => `${comment}\n${head(at)}`).join("\n") }, name: "sample" }));
    const project = projectOf(index, files);
    return project.symbols(0).map((symbol) => project.purpose(0, symbol));
  };
  expect(await purposes("rows.js", [
    "// `NaN` fails the comparison, so it is rejected too.", "// Errors contain a position, which has to fit the rows.", "// Only plain rows are merged.", "// Outside the recorder, so each try counts.", "// Writes are never read back.",
    "// Joins the rows with a comma.", "// Whether a row is empty.", "// Settles like the first row.", "// Write rows to the disk.", "/** Every row that is left. */", "/** Not through the cache. */",
  ])).toEqual(["", "", "", "", "", "Joins the rows with a comma.", "Whether a row is empty.", "Settles like the first row.", "Write rows to the disk.", "Every row that is left.", ""]);
  // C has no other form for what documents a function.
  expect(await purposes("rows.c", ["/* Raw mode: 1960 magic shit. */", "/* Free row heap allocated stuff. */"], (at) => `void part${at}(int row) {\n  row = 1;\n}\n`)).toEqual(["", "Free row heap allocated stuff."]);
});
