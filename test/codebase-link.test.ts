import { expect, test } from "bun:test";
import { analyseText } from "../shared/codebase/analyse/index.js";
import { classifyPath } from "../shared/codebase/classify.js";
import { linkFiles, type LinkFile } from "../shared/codebase/link.js";
import { readManifest } from "../shared/codebase/manifest.js";
import { createResolver } from "../shared/codebase/resolve.js";
import type { AnalysedCategory } from "../shared/codebase/types.js";

/** Link a small repository and write each edge as "from -> to: names", with `~` for a use without an import. `scripts` may be run, as the forge says. */
function link(repository: Record<string, string>, scripts: readonly string[] = []) {
  const paths = Object.keys(repository).sort();
  const files: LinkFile[] = paths.map((path) => ({ path, category: classifyPath(path, scripts.includes(path)).category as AnalysedCategory, analysis: analyseText(path, repository[path]!) }));
  const resolver = createResolver({
    paths, read: (path) => repository[path],
    manifests: paths.flatMap((path) => readManifest(path, repository[path]!) ?? []),
    facts: files.map(({ path, analysis }) => [path, analysis.language, analysis.facts] as const),
  });
  const links = linkFiles(files, resolver);
  return {
    edges: files.flatMap(({ path }, at) => links.edges[at]!.map(({ to, names, reference }) => `${path} ${reference ? "~" : "->"} ${paths[to]}${names ? `: ${names.join(", ")}` : ""}`)),
    external: Object.fromEntries(files.flatMap(({ path }, at) => links.external[at]!.length ? [[path, links.external[at]!]] : [])),
    unresolved: files.flatMap(({ path }, at) => links.unresolved[at]!.map((specifier) => `${path}: ${specifier}`)),
    covers: Object.fromEntries(files.flatMap(({ path }, at) => links.covers[at]!.length ? [[path, links.covers[at]!.map((to) => paths[to])]] : [])),
    uses: (path: string, name: string) => { const at = paths.indexOf(path); return links.uses[at]!.get(files[at]!.analysis.facts.symbols.findIndex((symbol) => symbol.name === name)) ?? 0; },
  };
}

test("TypeScript: aliases, workspaces, barrels and members of a namespace import", () => {
  const { edges, external, unresolved, uses } = link({
    "tsconfig.json": `{ "compilerOptions": { "paths": { "@app/*": ["./src/*"] } } }`,
    "package.json": `{ "name": "root" }`,
    "packages/kit/package.json": `{ "name": "@acme/kit", "exports": { ".": "./dist/index.js" } }`,
    "packages/kit/src/index.ts": `export { cut as slice } from "./knife.js";`,
    "packages/kit/src/knife.ts": `export function cut() {}`,
    "src/main.ts": [
      `import React from "react";`, `import { readFile } from "fs/promises";`, `import { slice } from "@acme/kit";`,
      `import * as shapes from "@app/shapes";`, `import { gone } from "./gone";`, `import deep from "@scope/pkg/deep/file.js";`,
      `shapes.area(); shapes.missing(); slice(); void [React, readFile, gone, deep];`,
    ].join("\n"),
    "src/shapes.ts": `export const area = () => 1;\nexport const width = () => 2;`,
  });
  expect(edges).toEqual([
    "packages/kit/src/index.ts -> packages/kit/src/knife.ts: cut",
    "src/main.ts -> packages/kit/src/index.ts: slice",
    "src/main.ts -> src/shapes.ts: area",
  ]);
  expect(external["src/main.ts"]).toEqual(["@scope/pkg", "node:fs/promises", "react"]);
  expect(unresolved).toEqual(["src/main.ts: ./gone"]);
  // The use counts for the declaration, not for the barrel it came through.
  expect(uses("packages/kit/src/knife.ts", "cut")).toBe(2);
});

test("the folder that a package builds stands for its source, where the package says that this is what it offers", () => {
  const files = { "src/index.js": "export default function read() {}", "test/read.js": "const read = require('../lib');\nread();", "test/other.js": "require('../out-of-nowhere');" };
  const { edges, unresolved, covers } = link({ ...files, "package.json": `{ "name": "flags", "main": "lib/index.js", "module": "lib/index.mjs" }` });
  expect(edges).toEqual(["test/read.js -> src/index.js: read"]);
  expect(unresolved).toEqual(["test/other.js: ../out-of-nowhere"]);
  expect(covers["test/read.js"]).toEqual(["src/index.js"]);
  expect(link({ ...files, "package.json": `{ "name": "flags", "main": "index.js" }` }).unresolved).toContain("test/read.js: ../lib");
});

test("CommonJS: whole modules, members and what a file exports", () => {
  const { edges } = link({
    "lib/app.js": `var app = exports = module.exports = {};\napp.use = function use() {};`,
    "lib/index.js": `var proto = require('./app');\nvar cut = require('./utils').cut;\nmodule.exports = proto;`,
    "lib/utils.js": `exports.cut = function () {};\nexports.sew = function () {};`,
    "test/app.js": `const { sew } = require('../lib/utils');\nsew();`,
  });
  expect(edges).toEqual(["lib/index.js -> lib/app.js: app", "lib/index.js -> lib/utils.js: cut", "test/app.js -> lib/utils.js: sew"]);
});

test("Python: relative imports, submodules, a src layout and names taken through a package", () => {
  const { edges, external, covers } = link({
    "src/shop/__init__.py": `from .cart import Cart as Cart`,
    "src/shop/cart.py": `import json\nimport requests\nfrom . import prices\nfrom .models.item import Item\n\nclass Cart:\n    def total(self):\n        return prices.total(self)`,
    "src/shop/models/__init__.py": "",
    "src/shop/models/item.py": `class Item: ...`,
    "src/shop/prices.py": `def total(cart): ...\n\ndef tax(cart): ...`,
    "tests/test_cart.py": `from shop import Cart\n\ndef test_total():\n    assert Cart()`,
  });
  expect(edges).toEqual([
    "src/shop/__init__.py -> src/shop/cart.py: Cart",
    "src/shop/cart.py -> src/shop/prices.py: total",
    "src/shop/cart.py -> src/shop/models/item.py: Item",
    "tests/test_cart.py -> src/shop/__init__.py: Cart",
  ]);
  expect(external).toEqual({ "src/shop/cart.py": ["json", "requests"] });
  expect(covers).toEqual({ "tests/test_cart.py": ["src/shop/cart.py", "src/shop/__init__.py"] });
});

test("Go: packages by module path, and files of one package that need no import", () => {
  const { edges, external } = link({
    "go.mod": "module example.com/kv\n",
    "main.go": `package main\n\nimport (\n\t"fmt"\n\t"example.com/kv/store"\n\t"github.com/spf13/cobra/doc"\n)\n\nfunc main() { fmt.Println(store.Open(), doc.X, helper()) }`,
    "util.go": `package main\n\nfunc helper() int { return 1 }`,
    "store/store.go": `package store\n\nfunc Open() *Table { return newTable() }`,
    "store/table.go": `package store\n\ntype Table struct{}\n\nfunc newTable() *Table { return nil }`,
  });
  expect(edges).toEqual(["main.go -> store/store.go: Open", "main.go ~ util.go: helper", "store/store.go ~ store/table.go: Table, newTable"]);
  expect(external).toEqual({ "main.go": ["fmt", "github.com/spf13/cobra"] });
});

test("Rust: modules, and `use` paths that lead to the declaring file", () => {
  const { edges, external } = link({
    "Cargo.toml": `[package]\nname = "mini-kv"\n`,
    "src/lib.rs": `pub mod store;\nmod frame;\npub use frame::Frame;`,
    "src/frame.rs": `pub struct Frame;`,
    "src/store.rs": `use crate::Frame;\nuse bytes::Bytes;\npub fn put(f: Frame, b: Bytes) {}`,
    "src/bin/cli.rs": `use mini_kv::store::put;\nfn main() { put() }`,
  });
  expect(edges).toEqual([
    "src/bin/cli.rs -> src/store.rs: put",
    "src/lib.rs -> src/store.rs",
    "src/lib.rs -> src/frame.rs: Frame",
    "src/store.rs -> src/frame.rs: Frame",
  ]);
  expect(external).toEqual({ "src/store.rs": ["bytes"] });
});

test("Rust: a module that `use super::*` brings in is not a package", () => {
  const { edges, external } = link({
    "Cargo.toml": `[package]\nname = "mini-kv"\n\n[dependencies]\nlog = "0.4"\n\n[target.'cfg(unix)'.dependencies]\nsignal-hook = { version = "0.3" }\n`,
    "src/lib.rs": `pub mod logger;`,
    "src/logger.rs": `pub enum Level { Low }`,
    "src/bin/tool.rs": `use mini_kv::logger;\n\nmod commands;\n\nfn main() { logger::Level::Low; }`,
    "src/bin/commands/mod.rs": `use super::*;\n\nmod log;\nmod signal_hook;\nmod run;`,
    "src/bin/commands/log.rs": `pub struct LogCommand;`,
    "src/bin/commands/signal_hook.rs": `pub struct HookCommand;`,
    // \`logger\` is the library's own module. \`log\` and \`signal_hook\` are crates the manifest lists, whatever lies beside this file.
    "src/bin/commands/run.rs": `use log::info;\nuse logger::Level;\nuse signal_hook::flag;\nuse unlisted::Thing;\nuse super::*;\n\npub fn run(level: Level, thing: Thing) { info(level); flag(thing); }`,
  });
  expect(edges).toContain("src/bin/commands/run.rs -> src/logger.rs: Level");
  expect(external).toEqual({ "src/bin/commands/run.rs": ["log", "signal_hook", "unlisted"] });
});

test("Java and Kotlin: imports, and types of the same package", () => {
  const { edges, external, covers } = link({
    "src/main/java/org/acme/samples/App.java": `package org.acme.samples;\n\nimport java.util.List;\nimport org.acme.model.Item;\n\npublic class App {\n  Item item;\n  Shelf shelf;\n}`,
    "src/main/java/org/acme/samples/Shelf.java": `package org.acme.samples;\n\npublic class Shelf {}`,
    "src/main/kotlin/org/acme/model/Item.kt": `package org.acme.model\n\nclass Item`,
    "src/test/java/org/acme/samples/AppTests.java": `package org.acme.samples;\n\nimport org.junit.jupiter.api.Test;\n\nclass AppTests {\n  App app;\n}`,
  });
  expect(edges).toEqual([
    "src/main/java/org/acme/samples/App.java -> src/main/kotlin/org/acme/model/Item.kt: Item",
    "src/main/java/org/acme/samples/App.java ~ src/main/java/org/acme/samples/Shelf.java: Shelf",
    "src/test/java/org/acme/samples/AppTests.java ~ src/main/java/org/acme/samples/App.java: App",
  ]);
  expect(external["src/test/java/org/acme/samples/AppTests.java"]).toEqual(["org.junit.jupiter"]);
  expect(covers).toEqual({ "src/test/java/org/acme/samples/AppTests.java": ["src/main/java/org/acme/samples/App.java"] });
});

test("C: headers, the file that implements them, and libraries fetched at build time", () => {
  const { edges, external, unresolved } = link({
    "include/list.h": `struct list;\nvoid list_push(struct list *l);`,
    "src/list.c": `#include "list.h"\nvoid list_push(struct list *l) {}`,
    "src/main.c": `#include <stdio.h>\n#include <openssl/ssl.h>\n#include "gtest/gtest.h"\n#include "config.h"\n#include "list.h"\nint main(void) { list_push(0); return 0; }`,
  });
  expect(edges).toEqual(["src/list.c -> include/list.h", "src/main.c -> include/list.h: list_push", "src/main.c ~ src/list.c: list_push"]);
  expect(external).toEqual({ "src/main.c": ["gtest", "openssl", "stdio.h"] });
  expect(unresolved).toEqual(["src/main.c: config.h"]);
});

test("Ruby: requires, and constants looked up through the modules around them", () => {
  const { edges } = link({
    "lib/shop.rb": `require 'rack'\nrequire 'shop/cart'\nmodule Shop\n  def self.open = Cart.new(Rack::Request)\nend`,
    "lib/shop/cart.rb": `module Shop\n  class Cart\n    def price = Pricing::Table.new\n  end\nend`,
    "lib/shop/pricing/table.rb": `module Shop\n  module Pricing\n    class Table; end\n  end\nend`,
    // Reopening a class of another library makes this file no home for it.
    "lib/shop/patches.rb": `module Rack\n  class Request; end\nend`,
  });
  expect(edges).toEqual(["lib/shop.rb -> lib/shop/cart.rb: Cart", "lib/shop/cart.rb ~ lib/shop/pricing/table.rb: Table"]);
});

test("C#, PHP and Swift: namespaces and whole programs", () => {
  expect(link({
    "src/Cart.cs": `using System.Text;\nnamespace Shop.Web;\npublic class Cart { Money total; }`,
    "src/Money.cs": `namespace Shop;\npublic struct Money { }`,
  }).edges).toEqual(["src/Cart.cs ~ src/Money.cs: Money"]);
  expect(link({
    "src/App.php": `<?php\nnamespace Shop;\nuse Shop\\Http\\Router;\nuse Psr\\Log\\LoggerInterface;\nclass App { function run() { return new Router(new Cart()); } }`,
    "src/Cart.php": `<?php\nnamespace Shop;\nclass Cart {}`,
    "src/Http/Router.php": `<?php\nnamespace Shop\\Http;\nclass Router {}`,
  })).toMatchObject({ edges: ["src/App.php -> src/Http/Router.php: Router", "src/App.php ~ src/Cart.php: Cart"], external: { "src/App.php": ["Psr\\Log"] } });
  expect(link({
    "Sources/App.swift": `import Foundation\nstruct App { let cart = Cart() }`,
    "Sources/Cart.swift": `struct Cart {}`,
  }).edges).toEqual(["Sources/App.swift ~ Sources/Cart.swift: Cart"]);
});

test("Shell: sourced files, scripts that are run, and functions only where a command stands", () => {
  const { edges } = link({
    "bin/run.sh": `#!/bin/sh\n. ./lib/log.sh\nsay_hello\ncase "$1" in\n  start) ./bin/start-all.sh ;;\nesac`,
    "bin/start-all.sh": `#!/bin/sh\necho start`,
    "lib/log.sh": `say_hello() { echo hello; }\nstart() { :; }`,
  });
  expect(edges).toEqual(["bin/run.sh -> lib/log.sh: say_hello", "bin/run.sh -> bin/start-all.sh"]);
});

test("Shell: a script leads to those it starts, also to all of which it runs the one it is asked for", () => {
  const { edges, unresolved } = link({
    // Only what is read into the script shares its functions. What it starts keeps its own.
    "src/walk": `#!/bin/sh\nhere="$(dirname "$0")"\nroot="$("$here/find-root")"\n. "$here/lib/say"\nsay_it "$root"\n"$here/walk-$1" "$@"\npython3 "$here/tools/count.py"\n"$here/not-there/at-all"\n`,
    "src/find-root": `#!/bin/sh\nsay_it() { :; }\npwd\n`,
    "src/lib/say": `#!/bin/sh\nsay_it() { echo "$1"; }\n`,
    "src/walk-home": `#!/bin/sh\nsay_it() { :; }\ncd\n`,
    "src/walk-on": `#!/bin/sh\necho on\n`,
    "src/walk-notes.md": "# Notes\n",
    "src/tools/count.py": "print(1)\n",
    // As many of them lie in another folder, but those beside the script are meant.
    "old/walk-away": `#!/bin/sh\necho away\n`, "old/walk-back": `#!/bin/sh\necho back\n`, "old/walk-in": `#!/bin/sh\necho in\n`,
  }, ["src/walk", "src/find-root", "src/lib/say", "src/walk-home", "src/walk-on", "old/walk-away", "old/walk-back", "old/walk-in"]);
  expect(edges).toEqual(["src/walk -> src/find-root", "src/walk -> src/lib/say: say_it", "src/walk -> src/walk-home", "src/walk -> src/walk-on", "src/walk -> src/tools/count.py"]);
  expect(unresolved).toEqual([]);
  // One alone may be anything, and a folder further away is taken when it holds them.
  expect(link({ "bin/tool": `#!/bin/sh\n"$here/tool-$1"\n`, "libexec/tool-add": "#!/bin/sh\necho\n", "libexec/tool-list": "#!/bin/sh\necho\n" }, ["bin/tool", "libexec/tool-add", "libexec/tool-list"]).edges).toEqual(["bin/tool -> libexec/tool-add", "bin/tool -> libexec/tool-list"]);
  expect(link({ "bin/tool": `#!/bin/sh\n"$here/tool-$1"\n`, "libexec/tool-add": "#!/bin/sh\necho\n" }, ["bin/tool", "libexec/tool-add"]).edges).toEqual([]);
});
