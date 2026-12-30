/** What a path is, judged from the path alone, and which language a file is written in. */
import type { FileCategory } from "./types.js";

const LANGUAGE_BY_EXTENSION: Readonly<Record<string, string>> = {
  ts: "typescript", tsx: "typescript", mts: "typescript", cts: "typescript",
  js: "javascript", jsx: "javascript", mjs: "javascript", cjs: "javascript", es6: "javascript",
  py: "python", pyi: "python", pyw: "python",
  go: "go", rs: "rust",
  java: "java", kt: "kotlin", kts: "kotlin",
  c: "c", h: "c",
  cc: "cpp", cpp: "cpp", cxx: "cpp", hpp: "cpp", hh: "cpp", hxx: "cpp", ino: "cpp", ipp: "cpp", tpp: "cpp",
  cs: "csharp", rb: "ruby", rake: "ruby", gemspec: "ruby", ru: "ruby", php: "php", swift: "swift",
  sh: "shell", bash: "shell", zsh: "shell", ksh: "shell", bats: "shell",
  md: "markdown", mdx: "markdown", markdown: "markdown",
  rst: "restructuredtext", adoc: "asciidoc", txt: "text", org: "org",
  json: "json", jsonc: "json", json5: "json", yaml: "yaml", yml: "yaml", toml: "toml",
  ini: "ini", cfg: "ini", conf: "ini", properties: "ini", env: "ini", xml: "xml", plist: "xml",
  html: "html", htm: "html", css: "css", scss: "scss", sass: "scss", less: "less",
  vue: "vue", svelte: "svelte", astro: "astro",
  ejs: "template", erb: "template", hbs: "template", handlebars: "template", mustache: "template", jinja: "template",
  jinja2: "template", j2: "template", njk: "template", liquid: "template", twig: "template", haml: "template",
  slim: "template", pug: "template", tmpl: "template", gohtml: "template", cshtml: "template", razor: "template",
  sql: "sql", graphql: "graphql", gql: "graphql", proto: "protobuf", prisma: "prisma",
  lua: "lua", dart: "dart", scala: "scala", sc: "scala", ex: "elixir", exs: "elixir", erl: "erlang",
  hs: "haskell", ml: "ocaml", mli: "ocaml", clj: "clojure", cljs: "clojure", zig: "zig", nim: "nim",
  jl: "julia", r: "r", pl: "perl", pm: "perl", m: "objective-c", mm: "objective-c",
  nix: "nix", tf: "terraform", hcl: "terraform", cmake: "cmake", gradle: "groovy", groovy: "groovy",
  ps1: "powershell", bat: "batch", cmd: "batch", el: "elisp", vim: "vimscript", sol: "solidity", fish: "fish",
  fs: "fsharp", fsx: "fsharp", v: "verilog", sv: "verilog", tex: "tex", typ: "typst", qnt: "quint",
};

const LANGUAGE_BY_NAME: Readonly<Record<string, string>> = {
  makefile: "makefile", gnumakefile: "makefile", justfile: "makefile", dockerfile: "dockerfile", containerfile: "dockerfile",
  "cmakelists.txt": "cmake", gemfile: "ruby", rakefile: "ruby", vagrantfile: "ruby", podfile: "ruby", brewfile: "ruby",
  jenkinsfile: "groovy", "build.bazel": "starlark", "module.bazel": "starlark", workspace: "starlark", procfile: "yaml",
  "go.mod": "gomod", "go.work": "gomod",
};

const SHEBANG_LANGUAGES: ReadonlyArray<readonly [RegExp, string]> = [
  [/\b(?:ba|z|k|da|a)?sh\b/, "shell"], [/\bpython[\d.]*\b/, "python"],
  [/\b(?:bun|deno|ts-node|tsx)\b/, "typescript"], [/\bnode(?:js)?\b/, "javascript"],
  [/\bruby\b/, "ruby"], [/\bphp\b/, "php"], [/\bperl\b/, "perl"], [/\blua\b/, "lua"],
];

/** Languages with a structural analyser; the rest get line counts only. */
export const ANALYSED_LANGUAGES = [
  "typescript", "javascript", "vue", "svelte", "astro", "python", "go", "rust", "java", "kotlin", "c", "cpp", "csharp", "ruby", "php", "swift", "shell", "markdown",
] as const;

/** Languages that lay a page out rather than say what a program does. */
const PAGE_LANGUAGES = /^(?:html|css|scss|less|template)$/;
export const isPageLanguage = (language: string): boolean => PAGE_LANGUAGES.test(language);

/** The language that a repository is mostly written in, when there is no way to take that apart: nothing is known then of what its code holds and calls. */
export function unreadLanguage(languages: ReadonlyArray<{ language: string; lines: number }>): string | null {
  const code = languages.filter(({ language }) => !PAGE_LANGUAGES.test(language));
  const unread = code.filter(({ language }) => !(ANALYSED_LANGUAGES as readonly string[]).includes(language));
  const lines = (all: typeof code) => all.reduce((sum, one) => sum + one.lines, 0);
  return lines(unread) * 2 > lines(code) ? [...unread].sort((a, b) => b.lines - a.lines)[0]!.language : null;
}

export const PROGRAMMING_LANGUAGES: ReadonlySet<string> = new Set<string>([
  ...ANALYSED_LANGUAGES.filter((language) => language !== "markdown"),
  "template", "sql", "graphql", "protobuf", "prisma", "lua", "dart", "scala", "elixir", "erlang", "haskell",
  "ocaml", "clojure", "zig", "nim", "julia", "r", "perl", "objective-c", "terraform", "groovy", "powershell",
  "batch", "fish", "elisp", "vimscript", "solidity", "fsharp", "verilog", "html", "css", "scss", "less", "quint",
]);
const DOCUMENT_LANGUAGES = new Set(["markdown", "restructuredtext", "asciidoc", "org", "tex", "typst"]);
const DATA_LANGUAGES = new Set(["json", "yaml", "toml", "ini", "xml"]);

const VENDORED_SEGMENTS = new Set([
  "node_modules", "vendor", "vendored", "third_party", "third-party", "thirdparty", "3rdparty", "3rd-party", "3rd_party", "externals", "bower_components", "jspm_packages",
  "pods", "carthage", "godeps", "site-packages", ".venv", "venv", "virtualenv", ".yarn", ".pnpm", ".bundle",
]);

/** Build output wherever it appears. */
const GENERATED_SEGMENTS = new Set([
  "dist", ".next", ".nuxt", ".output", ".svelte-kit", "__pycache__", ".cache", ".turbo", ".parcel-cache", "__generated__",
  ".gradle", "deriveddata", "storybook-static", ".dart_tool", ".terraform", ".pytest_cache", ".mypy_cache", ".ruff_cache",
  ".tox", "htmlcov", ".nyc_output", ".eggs", "__snapshots__",
]);
/** Build output only at the top of a repository; deeper down these are ordinary directory names. */
const GENERATED_ROOTS = new Set(["out", "target", "coverage", "obj", "_build", "_site"]);
export const isOutputRoot = (folder: string): boolean => GENERATED_ROOTS.has(folder.toLowerCase());

const GENERATED_FILE = /(?:\.min\.(?:js|css|mjs)|\.bundle\.js|\.map|\.pb\.(?:go|cc|h)|_pb2(?:_grpc)?\.pyi?|\.g\.(?:dart|cs)|\.freezed\.dart|\.generated\.[a-z]+|\.gen\.(?:go|ts|js)|_generated\.(?:go|rs|ts)|\.designer\.cs|\.snap)$|(?:^|\/)zz_generated|\.egg-info\//i;

const LOCKFILES = new Set([
  "package-lock.json", "npm-shrinkwrap.json", "yarn.lock", "pnpm-lock.yaml", "bun.lock", "bun.lockb", "deno.lock",
  "cargo.lock", "go.sum", "go.work.sum", "poetry.lock", "pipfile.lock", "uv.lock", "pdm.lock", "composer.lock",
  "gemfile.lock", "flake.lock", "devenv.lock", "packages.lock.json", "package.resolved", "mix.lock", "pubspec.lock",
  "gradle.lockfile", "podfile.lock", "cartfile.resolved",
]);

const ASSET_EXTENSIONS = new Set([
  "png", "jpg", "jpeg", "gif", "webp", "ico", "bmp", "tif", "tiff", "avif", "heic", "psd", "ai", "sketch", "fig", "icns", "cur",
  "svg", "woff", "woff2", "ttf", "otf", "eot", "mp3", "mp4", "wav", "ogg", "webm", "mov", "avi", "flac", "m4a", "mkv",
  "pdf", "csv", "tsv", "jsonl", "ndjson", "ipynb", "glb", "gltf", "blend", "fbx", "stl", "vtt", "srt", "riv", "lottie", "po", "pot",
]);

const BINARY_EXTENSIONS = new Set([
  "zip", "tar", "gz", "tgz", "bz2", "xz", "7z", "rar", "jar", "war", "ear", "whl", "gem", "nupkg", "deb", "rpm", "dmg", "iso",
  "exe", "dll", "so", "dylib", "a", "o", "lib", "class", "pyc", "pyo", "pyd", "wasm", "bin", "dat", "db", "sqlite", "sqlite3",
  "onnx", "pt", "pth", "safetensors", "ckpt", "npy", "npz", "parquet", "arrow", "feather", "h5", "hdf5", "pkl", "pickle",
  "doc", "docx", "xls", "xlsx", "ppt", "pptx", "odt", "keystore", "jks", "p12", "pfx", "der", "ds_store", "apk", "ipa",
  "swp", "idx", "pack", "rlib", "rmeta", "pdb", "ttc", "gguf", "tflite", "mlmodel",
]);

const TEST_SEGMENTS = new Set([
  "test", "tests", "__tests__", "spec", "specs", "e2e", "__mocks__", "mocks", "fixtures", "__fixtures__",
  "testdata", "test-data", "testutil", "testutils", "snapshots", "golden", "cypress", "playwright", "integration-tests",
  "fuzz_targets", "fuzz-targets", "test-d", "test-dts", "test-types", "type-tests",
]);
/** `tests-` begins the name of nothing that a project is made of. In .NET a project of tests is named after the one it tests: `Acme.Json.Tests`. */
const TEST_FOLDER = /^tests[_-].+$|^(?:unit|integration|functional|e2e|end-to-end|smoke|acceptance|regression)[_-]?tests?$|\.(?:unit|integration|functional|e2e|smoke|acceptance|regression|system|performance|perf|component|architecture)?tests?$|\.test(?:console|apps?|sites?|host|projects?|util\w*|common|data|assets|support|helpers|objects?)$/;

const TEST_FILE = /[._-](?:test|tests|spec|e2e|stories|bench)\.[a-z0-9]+$|^(?:packages\/[^/]+\/)?tests?(?:-[^/]+)?\.[cm]?[jt]sx?$|^tests?\.(?:c|cc|cpp|cxx|py|rb|php|pl|lua|sh)$|(?:^|\/)(?:test_[^/]+\.py|conftest\.py|[^/]+_test\.[cm]?[jt]sx?|[^/]+_test\.(?:go|py|rb|rs|c|cc|cpp|dart|exs)|[^/]+_spec\.rb|[^/]+(?:Test|Tests|TestCase|IT|Spec)\.(?:java|kt|kts|cs|php|swift|scala|groovy))$/;

const EXAMPLE_SEGMENTS = new Set([
  "example", "examples", "sample", "samples", "demo", "demos", "playground", "playgrounds", "sandbox", "tutorial", "tutorials",
  "benchmark", "benchmarks", "benches", "bench", "jmh", "docs", "doc", "website", "docs_src", "docs-src", "doc_src",
]);
/** A class that says in its name that it only measures or shows the others. */
const EXAMPLE_CLASS = /[a-z\d](?:Benchmarks?|Examples?|Samples?|Demo)\.(?:java|kt|kts|scala|cs|swift|php)$/;

const DOC_NAMES = /^(?:readme|license|licence|copying|notice|authors|contributors|changelog|changes|history|news|contributing|code_of_conduct|security|support|maintainers|codeowners|governance|roadmap|todo|unlicense|patents|citation)(?:[.-][a-z0-9._-]*)?$/i;

const BUILD_NAMES = new Set([
  "makefile", "gnumakefile", "cmakelists.txt", "justfile", "taskfile.yml", "taskfile.yaml", "rakefile", "gemfile",
  "jenkinsfile", "procfile", "build.sbt", "pom.xml", "build.bazel", "workspace", "workspace.bazel", "module.bazel",
  "meson.build", "configure.ac", "configure", "build.rs", "setup.py", "build.zig", "flake.nix", "default.nix", "shell.nix",
  "devenv.nix", "vagrantfile", "brewfile", "podfile", ".gitlab-ci.yml", ".travis.yml", "appveyor.yml", "azure-pipelines.yml",
  "tox.ini", "noxfile.py", "gruntfile.js", "gulpfile.js", "build.gradle", "build.gradle.kts", "settings.gradle",
  "settings.gradle.kts", "gradlew", "gradlew.bat", "mvnw", "mvnw.cmd", "package.swift", "cartfile", "go.mod", "go.work",
]);
const BUILD_LANGUAGES = new Set(["dockerfile", "makefile", "cmake", "starlark", "nix"]);
const BUILD_FILE = /^(?:docker-)?compose[^/]*\.ya?ml$|\.(?:gradle|gradle\.kts|bzl|mk|gemspec|csproj|sln|fsproj|vcxproj|props|targets)$/;

export interface PathClass {
  category: FileCategory;
  language: string | null;
}

function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  const ending = name.slice(dot + 1);
  // A script may be called after what it checks: `lists the 0.x versions`.
  return dot > 0 && /^[\w+~-]+$/.test(ending) ? ending.toLowerCase() : "";
}

export function baseName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

/** The directory holding `path`; "" for the repository root. */
export function directoryOf(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash < 0 ? "" : path.slice(0, slash);
}

/** Names that say nothing without a folder, because a project has several files called so. */
const SAID_OFTEN = /^(?:index|mod|lib|main|init|__init__|__main__|page|layout|route|\+\w+)\.\w+$/;

/** What people call a file when they talk about it: `engine.py`, but `benchmark/mod.rs`. */
export function spokenName(path: string): string {
  const name = baseName(path);
  const folder = baseName(directoryOf(path));
  return folder && SAID_OFTEN.test(name) ? `${folder}/${name}` : name;
}

/** Language from the file name alone; null when the name gives no hint. */
export function languageOfPath(path: string): string | null {
  const lower = baseName(path).toLowerCase();
  if (Object.hasOwn(LANGUAGE_BY_NAME, lower)) return LANGUAGE_BY_NAME[lower]!;
  if (/^dockerfile[.-]|\.dockerfile$/.test(lower)) return "dockerfile";
  if (/^\.env(?:\.|$)/.test(lower)) return "ini";
  const extension = extensionOf(lower);
  if (Object.hasOwn(LANGUAGE_BY_EXTENSION, extension)) return LANGUAGE_BY_EXTENSION[extension]!;
  if (/^\.(?:npm|yarn|curl|wget)rc$/.test(lower)) return "ini";
  return /^\.[a-z]+rc$/.test(lower) ? "json" : null;
}

/** Language named by a `#!` line, for scripts without an extension. */
export function languageOfShebang(text: string): string | null {
  if (!text.startsWith("#!")) return null;
  const line = text.slice(2, 200).split("\n")[0]!;
  return SHEBANG_LANGUAGES.find(([pattern]) => pattern.test(line))?.[1] ?? null;
}

/**
 * The folder that holds what is to be learned: the one that was asked for, or where all code of a repository lies in
 * folders such as `examples` or `website`, the one of these that holds it. What a path below it is, its own part says.
 */
export function homeOf(files: ReadonlyArray<{ path: string; category: FileCategory; size: number }>, subpath: string): string {
  const code = files.filter(({ path, category }) => category === "source" && !PAGE_LANGUAGES.test(languageOfPath(path) ?? ""));
  if (!code.length || code.some(({ path }) => !isExamplePath(path, subpath))) return subpath;
  const share = new Map<string, number>();
  const below = subpath ? subpath.length + 1 : 0;
  // A script at the very top, such as `bench.js`, is in no folder.
  for (const { path, size } of code) { const slash = path.indexOf("/", below); if (slash >= 0) share.set(path.slice(0, slash), (share.get(path.slice(0, slash)) ?? 0) + size); }
  const [top] = [...share].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0] ?? [];
  return top === undefined ? subpath : homeOf(files.filter(({ path }) => path.startsWith(`${top}/`)), top);
}

/** True for code that shows, measures or documents the project rather than being part of it. `home` is the folder the project is in. */
export function isExamplePath(whole: string, home = ""): boolean {
  const path = home && whole.startsWith(`${home}/`) ? whole.slice(home.length + 1) : whole;
  // Below `src/main/java` the directories spell a package name, such as `org.springframework.samples`.
  const directories = path.toLowerCase().replace(/((?:^|\/)src\/\w+\/(?:java|kotlin|scala|groovy)\/).*/, "$1").split("/").slice(0, -1);
  // A benchmark lying at the very top measures the project; one among the sources may be what the project does.
  return /^bench(?:mark)?s?(?:[_-][^/]*)?\.\w+$/i.test(path) || EXAMPLE_CLASS.test(path) || directories.some((segment) => EXAMPLE_SEGMENTS.has(segment.replace(/^_+/, "")) || /[\s_.-](?:examples?|samples?|demos?)$|^(?:examples?|samples?|demos?)[\s_-](?:apps?|projects?|code)$/.test(segment));
}

/** Scripts and tools kept beside a project for the people who work on it. */
export const isHelperPath = (path: string): boolean => /(?:^|\/)(?:scripts?|tools?|hack|ci|bench\w*|dev)\//i.test(path);

/**
 * Classify one path. The first rule that applies wins, in this order: vendored,
 * generated, lockfile, binary, asset, docs, test, build, config, source. `runs`
 * says that the file is marked as a program, which a script without an ending is.
 */
export function classifyPath(path: string, runs = false): PathClass {
  const directories = path.toLowerCase().split("/");
  const name = directories.pop() ?? "";
  const extension = extensionOf(name);
  const language = languageOfPath(path);

  if (directories.some((segment) => VENDORED_SEGMENTS.has(segment))) return { category: "vendored", language };
  if (GENERATED_ROOTS.has(directories[0] ?? "") || GENERATED_FILE.test(path)
    || directories.some((segment) => GENERATED_SEGMENTS.has(segment) || segment.startsWith("cmake-build-"))) {
    return { category: "generated", language };
  }
  if (LOCKFILES.has(name)) return { category: "lockfile", language };
  if (BINARY_EXTENSIONS.has(extension) || name === ".ds_store") return { category: "binary", language: null };
  if (ASSET_EXTENSIONS.has(extension)) return { category: "asset", language: null };

  const inTests = directories.some((segment) => TEST_SEGMENTS.has(segment) || TEST_FOLDER.test(segment))
    // Programs that throw random input at a library lie at the top. Deeper down, such a folder may be what a project does.
    || (/^fuzz(?:ing|ers?)?$/.test(directories[0] ?? "") && /^(?:c|cpp|rust|go|shell)$/.test(language ?? ""));
  const isCode = language !== null && PROGRAMMING_LANGUAGES.has(language);
  if (DOC_NAMES.test(name) && !isCode) return { category: "docs", language: language ?? "text" };
  if (isCode && (inTests || TEST_FILE.test(path))) return { category: "test", language };
  if (language !== null && DOCUMENT_LANGUAGES.has(language)) return { category: "docs", language };
  // The pages of a manual, often generated and by far the largest part of a repository, are not its source.
  if (language !== null && /^(?:html|css|scss|less)$/.test(language) && directories.slice(0, 2).some((segment) => /^(?:docs?|documentation|api-?docs|javadoc)$/.test(segment))) return { category: "docs", language };
  if (BUILD_NAMES.has(name) || (language !== null && BUILD_LANGUAGES.has(language)) || BUILD_FILE.test(name)
    || /(?:^|\/)\.(?:github\/workflows|circleci)\//.test(path)) {
    return { category: "build", language: language ?? (/(?:proj|props|targets)$/.test(name) ? "xml" : null) };
  }
  if (language === "text") return { category: /^(?:dev-?|test-?)?requirements.*\.txt$/.test(name) ? "build" : inTests ? "test" : "docs", language };
  if (language !== null && DATA_LANGUAGES.has(language)) return { category: inTests ? "test" : "config", language };
  if (/[\w-]\.(?:config|conf|setup)\.[cm]?[jt]s$/.test(name) || /^\.[a-z0-9_-]+rc(?:\.[cm]?js)?$/.test(name)) return { category: "config", language };
  if (isCode) return { category: "source", language };
  if (name.startsWith(".") || language !== null) return { category: "config", language };
  // No extension and no known name: a script when it can be run or sits where scripts live, otherwise an unidentified file.
  const inScripts = directories.some((segment) => segment === "bin" || segment === "scripts" || segment === "exe" || segment === "hooks" || segment === "libexec");
  return { category: runs || (inScripts && !extension) ? inTests ? "test" : "source" : "asset", language: null };
}

/** What a program writes above its output. A sentence that only speaks of generated code does not start like that. */
const BANNER = /^[\s/*#;<!"'%.{(-]*(?:(?:note|notice|warning|attention|important|caution)\b[\s:!-]*)?(?:@generated\b|<?auto-?generated\b(?=>| (?:file|by|code|from|with|using))|(?:code|file) (?:was |is )?(?:auto(?:matically )?-?)?generated by\b|(?:automatically )?generated (?:automatically )?(?:by|from|with|using)\b.*\bdo not (?:edit|modify)\b|automatically (?:generated|created) (?:by|from|with|using)\b|(?:this is an? )?(?:auto-?)?generated (?:code|file)\b.*\bdo not (?:edit|modify)\b|this (?:file|code|header|module|source(?: file)?) (?:is|was|has been) (?:auto(?:matically )?-?)?generated\b)/i;
/** The comments a file opens with. */
const OPENING = /^(?:\s+|#![^\n]*|<\?(?:php|xml)[^\n]*|(?:\/\/|#|--|;|%|')[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|<!--[\s\S]*?(?:-->|$)|\{-[\s\S]*?(?:-\}|$)|("""|\'\'\')[\s\S]*?(?:\1|$)|["']use strict["'];?|package [\w.]+;?)*/;
const OPENING_OF_A_DOCUMENT = /^(?:\s+|<!--[\s\S]*?(?:-->|$)|\.\. [^\n]*)*/;

/** Text that is machine-written: it opens with the banner of a generator, or is a bundle with very long lines. */
export function looksGenerated(text: string, isDocument = false): boolean {
  const opening = (isDocument ? OPENING_OF_A_DOCUMENT : OPENING).exec(text.slice(0, 1000))![0];
  if (opening.split("\n").some((line) => BANNER.test(line))) return true;
  if (text.length < 20_000) return false;
  return text.length / (text.split("\n").length) > 400;
}

/** Text that is not text: NUL bytes, or many characters that no text has. Letters of an older encoding come out as U+FFFD, a few to a line. */
export function looksBinary(text: string): boolean {
  const sample = text.slice(0, 8000);
  if (sample.includes("\0")) return true;
  const share = (pattern: RegExp) => (sample.match(pattern)?.length ?? 0) / Math.max(1, sample.length);
  return share(/[\u0001-\u0008\u000e-\u001a]/g) > 0.02 || share(/\ufffd/g) > 0.1;
}
