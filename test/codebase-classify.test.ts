import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { classifyPath, homeOf, isExamplePath, languageOfShebang, looksBinary, looksGenerated, spokenName } from "../shared/codebase/classify.js";
import { FILE_CATEGORIES } from "../shared/codebase/types.js";

const cases: Array<[string, string, string | null]> = [
  ["src/index.ts", "source", "typescript"], ["web/src/App.tsx", "source", "typescript"], ["lib/router.js", "source", "javascript"],
  ["src/flask/app.py", "source", "python"], ["cmd/server/main.go", "source", "go"], ["src/bin/server.rs", "source", "rust"],
  ["include/leveldb/db.h", "source", "c"], ["src/Main.kt", "source", "kotlin"], ["app/models/user.rb", "source", "ruby"],
  ["Sources/App/main.swift", "source", "swift"], ["src/App.vue", "source", "vue"], ["bin/console", "source", null],
  ["test/app.test.ts", "test", "typescript"], ["tests/test_basic.py", "test", "python"], ["mux_test.go", "test", "go"],
  ["src/test/java/org/x/OwnerTests.java", "test", "java"], ["src/OwnerControllerTest.java", "test", "java"], ["spec/helpers_spec.rb", "test", "ruby"],
  ["src/__tests__/a.jsx", "test", "javascript"], ["test/fixtures/data.json", "test", "json"], ["src/latest.ts", "source", "typescript"], ["src/contest.py", "source", "python"],
  ["test-d/index.ts", "test", "typescript"], ["type-tests/get.ts", "test", "typescript"], ["tests-proc-macro/src/lib.rs", "test", "rust"], ["src/test-runner/run.ts", "source", "typescript"],
  ["fuzzing/inputs/one.json", "config", "json"], ["fuzzing/afl.c", "test", "c"], ["fuzz/fuzz_targets/read.rs", "test", "rust"], ["src/fuzzing/engine.py", "source", "python"], ["fuzz/run.go", "test", "go"],
  ["test.c", "test", "c"], ["tests.py", "test", "python"], ["src/test.c", "source", "c"],
  ["README.md", "docs", "markdown"], ["LICENSE", "docs", "text"], ["docs/guide.rst", "docs", "restructuredtext"], ["CHANGELOG", "docs", "text"], [".github/CODEOWNERS", "docs", "text"], ["src/history.ts", "source", "typescript"],
  ["package.json", "config", "json"], ["tsconfig.json", "config", "json"], [".eslintrc", "config", "json"], [".npmrc", "config", "ini"], ["vite.config.ts", "config", "typescript"],
  ["Makefile", "build", "makefile"], ["Dockerfile", "build", "dockerfile"], [".github/workflows/ci.yml", "build", "yaml"], ["setup.py", "build", "python"],
  ["go.mod", "build", "gomod"], ["requirements-dev.txt", "build", "text"], ["App.csproj", "build", "xml"], ["build.rs", "build", "rust"],
  ["package-lock.json", "lockfile", "json"], ["Cargo.lock", "lockfile", null], ["go.sum", "lockfile", null],
  ["node_modules/x/index.js", "vendored", "javascript"], ["vendor/github.com/x/y.go", "vendored", "go"], ["third_party/zlib/inflate.c", "vendored", "c"],
  ["dist/index.js", "generated", "javascript"], ["packages/a/dist/index.js", "generated", "javascript"], ["api/user.pb.go", "generated", "go"], ["app.min.js", "generated", "javascript"],
  ["target/debug/x.rs", "generated", "rust"], ["src/target/mod.rs", "source", "rust"],
  ["3rdparty/zip/zip.c", "vendored", "c"], ["externals/json/json.hpp", "vendored", "cpp"], ["Src/Acme.Rows.Tests/RowTest.cs", "test", "csharp"], ["Src/Acme.Rows.TestConsole/Program.cs", "test", "csharp"], ["packages/rows/test-dts/rows.ts", "test", "typescript"],
  ["logo.png", "asset", null], ["data/rows.csv", "asset", null], ["lib/native.so", "binary", null], ["model.onnx", "binary", null],
];

describe("classifyPath", () => {
  for (const [path, category, language] of cases) test(`${path} is ${category}`, () => expect(classifyPath(path)).toEqual({ category, language } as never));

  test("is total and depends on nothing but the path", () => {
    fc.assert(fc.property(fc.string({ maxLength: 80, unit: "grapheme" }), (path) => {
      const first = classifyPath(path);
      expect(FILE_CATEGORIES).toContain(first.category);
      expect(classifyPath(path)).toEqual(first);
    }), { numRuns: 500 });
  });
  test("a file with no ending is code where scripts lie, or when it is marked as a program", () => {
    for (const [path, plain, marked] of [["bin/walk", "source", "source"], ["src/walk", "asset", "source"], ["walk", "asset", "source"], ["tests/walk", "asset", "test"], ["checks/lists the 0.2.x versions", "asset", "source"], ["LICENSE", "docs", "docs"], ["logo.png", "asset", "asset"]] as const) {
      expect([path, classifyPath(path).category, classifyPath(path, true).category]).toEqual([path, plain, marked]);
    }
  });
  test("a dependency directory wins over everything inside it", () => {
    fc.assert(fc.property(fc.constantFrom(...cases), ([path]) => expect(classifyPath(`node_modules/pkg/${path}`).category).toBe("vendored")));
  });
  test("a test directory never turns code into source", () => {
    fc.assert(fc.property(fc.constantFrom("a.ts", "b.py", "c.go", "d.rs", "e.java"), fc.constantFrom("test", "tests", "__tests__", "spec"), (file, dir) => expect(classifyPath(`${dir}/deep/${file}`).category).toBe("test")));
  });
});

test("examples and documentation sites are recognised as peripheral", () => {
  for (const path of ["examples/auth/index.js", "_examples/rest/main.go", "docs/conf.py", "docs_src/first/run.py", "benches/run.rs", "benchmark_build_times.sh", "bench.js", "metrics/src/main/java/org/acme/ReadBenchmark.java"]) expect(isExamplePath(path)).toBe(true);
  for (const path of ["src/examples.ts", "src/benchmark.ts", "src/bench_rows.rs", "lib/index.js", "src/main/java/org/acme/samples/App.java"]) expect(isExamplePath(path)).toBe(false);
});

test("a project that lies in such a folder is no example of itself", () => {
  const files = (...paths: string[]) => paths.map((path) => ({ path, category: classifyPath(path).category, size: 10 }));
  expect(homeOf(files("src/a.ts", "examples/b.ts"), "")).toBe("");
  expect(homeOf(files("README.md", "website/src/a.ts", "website/docs/b.ts"), "")).toBe("website");
  expect(homeOf(files("examples/todo/src/a.ts", "examples/todo/src/b.ts"), "examples/todo")).toBe("examples/todo");
  expect(homeOf(files("examples/a/x.ts", "examples/b/y.ts", "docs/z.py"), "")).toBe("examples");
  expect(homeOf(files("README.md"), "docs")).toBe("docs");
  expect([isExamplePath("examples/todo/src/a.ts", "examples/todo"), isExamplePath("examples/todo/demo/a.ts", "examples/todo"), isExamplePath("examples/other/a.ts", "examples/todo")]).toEqual([false, true, true]);
});

test("a file is called by its own name, or with its folder where many have that name", () => {
  const spoken = { "src/engine.py": "engine.py", "src/benchmark/mod.rs": "benchmark/mod.rs", "lib/index.js": "lib/index.js", "index.js": "index.js", "pkg/click/__init__.py": "click/__init__.py", "src/maintain.rs": "maintain.rs" };
  for (const [path, name] of Object.entries(spoken)) expect(spokenName(path)).toBe(name);
});

test("a shebang names the language of a script without an extension", () => {
  expect(languageOfShebang("#!/usr/bin/env python3\n")).toBe("python");
  expect(languageOfShebang("#!/bin/bash -e\n")).toBe("shell");
  expect(languageOfShebang("#!/usr/bin/env -S bun run\n")).toBe("typescript");
  expect(languageOfShebang("#!/usr/bin/env node\n")).toBe("javascript");
  expect(languageOfShebang("# just a comment")).toBeNull();
});

test("machine-written and binary text is recognised from its content", () => {
  expect(looksGenerated("// Code generated by protoc-gen-go. DO NOT EDIT.\npackage x")).toBe(true);
  expect(looksGenerated(`var a=${"x+".repeat(20_000)}1`)).toBe(true);
  expect(looksGenerated("// This module generates code.\nexport const a = 1;\n")).toBe(false);
  // A project that writes code speaks of generated code itself.
  expect(looksGenerated("// Turns a schema into code.\nconst HEADER = '// Code generated by protogen. DO NOT EDIT.';\n")).toBe(false);
  expect(looksGenerated("# protogen\n\nWrites clients. Its files are\nautomatically generated by protogen on save.\n", true)).toBe(false);
  for (const banner of [
    "# -*- coding: utf-8 -*-\n# Generated by the protocol buffer compiler.  DO NOT EDIT!", "/*\n * Copyright 2020 The Authors\n */\n/* Automatically generated by re2c */", "/* eslint-disable */\n// @generated by protobuf-ts", "// <auto-generated>\n//   by a tool",
    "/**\n * Autogenerated by Thrift Compiler (0.9)\n */", "<?php\n// This file is auto-generated from db.sql", "#!/bin/sh\n# Generated by Autoconf; do not edit", "// GENERATED CODE - DO NOT MODIFY BY HAND", "// WARNING: This file was automatically generated by x",
  ]) expect([banner, looksGenerated(`${banner}\nx = 1\n`)]).toEqual([banner, true]);
  expect(looksGenerated("<!-- This file is automatically generated by docgen -->\n# API\n", true)).toBe(true);
  // Accents of an older encoding are letters that were lost, not machine code.
  expect(looksBinary("# Calcule le co\ufffdt d\ufffdj\ufffd pay\ufffd par l'\ufffdl\ufffdve cette ann\ufffde-l\ufffd.\nx = 1\n".padEnd(120))).toBe(false);
  expect(looksBinary("\ufffd\ufffdQ\ufffd\ufffd".repeat(40))).toBe(true);
  expect(looksBinary("\u0000\u0001ELF")).toBe(true);
  expect(looksBinary("plain text, with ünïcödé")).toBe(false);
});
