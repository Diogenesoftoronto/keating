/** Finds the repository file an import means, and names the package when it means none. */
import type { FileFacts, ImportedName, ImportFact } from "./analyse/source-text.js";
import { baseName, directoryOf } from "./classify.js";
import { compareText } from "./hash.js";
import { parseLooseJson, type Manifest } from "./manifest.js";

/** One file an import reaches, with the names it takes from there. */
export interface ImportMatch {
  path: string;
  names: ImportedName[];
}

export interface Resolution {
  matches: ImportMatch[];
  /** The package or standard-library module, when the import leaves the repository. */
  external?: string;
  /** Set when the import names something in this repository that no listed file provides. */
  missing?: true;
}

export interface Resolver {
  resolve(from: string, language: string, fact: ImportFact): Resolution;
  /** The file a package's own name leads to: its `main`, `exports`, crate root or `__init__`. */
  packageFile(manifest: Manifest): string | null;
  /** The listed source of a file a manifest names, which may be its build output. */
  declaredFile(manifest: Manifest, target: string): string | null;
  /** Files declaring `name` in a Java, Kotlin, C# or PHP package or namespace, or every file of the package. */
  inPackage(space: string, name?: string): readonly string[];
  /** The Rust modules between the crate root and a file: `src/cmd/get.rs` is `cmd::get`. */
  rustModule(path: string): { root: string; segments: string[] } | null;
}

/** Of the scripts that one of them chooses from, this many are shown as the ones it starts. */
const MOST_ALIKE = 60;
const SCRIPT_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".d.ts", ".js", ".jsx", ".mjs", ".cjs", ".vue", ".svelte", ".astro", ".json", ".css", ".scss"];
/** Which condition of a package's `exports` to follow first: the one closest to the source. */
const CONDITIONS = ["source", "development", "bun", "import", "module", "default", "require", "node", "browser", "react-server", "types"];

const NODE_MODULES = new Set("assert async_hooks buffer child_process cluster console constants crypto dgram diagnostics_channel dns domain events fs http http2 https inspector module net os path perf_hooks process punycode querystring readline repl stream string_decoder sys timers tls trace_events tty url util v8 vm wasi worker_threads zlib".split(" "));
const PYTHON_MODULES = new Set("__future__ _thread abc aifc argparse array ast asyncio atexit base64 bdb binascii bisect builtins bz2 calendar cgi cgitb chunk cmath cmd code codecs codeop collections colorsys compileall concurrent configparser contextlib contextvars copy copyreg cProfile crypt csv ctypes curses dataclasses datetime dbm decimal difflib dis distutils doctest email encodings ensurepip enum errno faulthandler fcntl filecmp fileinput fnmatch fractions ftplib functools gc getopt getpass gettext glob graphlib grp gzip hashlib heapq hmac html http imaplib imghdr imp importlib inspect io ipaddress itertools json keyword lib2to3 linecache locale logging lzma mailbox mailcap marshal math mimetypes mmap modulefinder msvcrt multiprocessing netrc nntplib ntpath numbers operator optparse os ossaudiodev pathlib pdb pickle pickletools pipes pkgutil platform plistlib poplib posix posixpath pprint profile pstats pty pwd py_compile pyclbr pydoc queue quopri random re readline reprlib resource rlcompleter runpy sched secrets select selectors shelve shlex shutil signal site smtpd smtplib sndhdr socket socketserver spwd sqlite3 sre_constants ssl stat statistics string stringprep struct subprocess sunau symtable sys sysconfig syslog tabnanny tarfile telnetlib tempfile termios test textwrap threading time timeit tkinter token tokenize tomllib trace traceback tracemalloc tty turtle types typing unicodedata unittest urllib uu uuid venv warnings wave weakref webbrowser winreg winsound wsgiref xdrlib xml xmlrpc zipapp zipfile zipimport zlib zoneinfo".split(" "));
const RUBY_MODULES = new Set("abbrev base64 benchmark bigdecimal bundler cgi coverage csv date delegate digest drb English erb etc fcntl fiddle fileutils find forwardable getoptlong io ipaddr irb json logger matrix minitest monitor mutex_m net nkf objspace observer open-uri open3 openssl optparse ostruct pathname pp prettyprint prime pstore psych pty racc rbconfig rdoc readline reline resolv rexml ripper rubygems securerandom set shellwords singleton socket stringio strscan syslog tempfile test time timeout tmpdir tsort un uri weakref yaml zlib".split(" "));
const APPLE_MODULES = /^(?:Foundation|UIKit|SwiftUI|AppKit|Combine|Dispatch|Darwin|Glibc|Swift|os|XCTest|Testing|Core\w+|AV\w+|Security|Network|SystemConfiguration|MobileCoreServices|UniformTypeIdentifiers|WebKit|MapKit|ObjectiveC|FoundationNetworking|WinSDK|Observation|StoreKit|UserNotifications|Accelerate|CryptoKit|OSLog)$/;

/** Headers of the C library and of the operating system. */
const C_HEADERS = /^(?:(?:sys|net|netinet|arpa|linux|asm|bits|mach|machine|gnu|rpc|xlocale)\/.*|(?:assert|complex|ctype|errno|fenv|float|inttypes|iso646|limits|locale|math|setjmp|signal|stdalign|stdarg|stdatomic|stdbool|stddef|stdint|stdio|stdlib|stdnoreturn|string|strings|tgmath|threads|time|uchar|wchar|wctype|unistd|fcntl|termios|termio|dirent|pthread|dlfcn|poll|sched|semaphore|spawn|syslog|netdb|glob|grp|pwd|regex|getopt|libgen|execinfo|utime|ucontext|aio|alloca|malloc|memory|paths|fnmatch|langinfo|nl_types|search|stropts|ulimit|utmp|wordexp|features|endian|byteswap|err|ifaddrs|windows|winsock2?|ws2tcpip|io|direct|process|conio|intrin|immintrin|xmmintrin|emmintrin|nmmintrin|arm_neon|cpuid|x86intrin)\.h)$/;
const CPP_HEADERS = new Set("algorithm any array atomic barrier bit bitset charconv chrono codecvt compare complex concepts condition_variable coroutine deque exception execution expected filesystem format forward_list fstream functional future initializer_list iomanip ios iosfwd iostream istream iterator latch limits list locale map memory memory_resource mutex new numbers numeric optional ostream print queue random ranges ratio regex scoped_allocator semaphore set shared_mutex source_location span sstream stack stacktrace stdexcept stop_token streambuf string string_view strstream syncstream system_error thread tuple type_traits typeindex typeinfo unordered_map unordered_set utility valarray variant vector version cassert ccomplex cctype cerrno cfenv cfloat cinttypes ciso646 climits clocale cmath csetjmp csignal cstdarg cstdbool cstddef cstdint cstdio cstdlib cstring ctgmath ctime cuchar cwchar cwctype".split(" "));

/** Whether a module ships with the language, so it is not something a project depends on. */
export function isStandardLibrary(language: string, name: string): boolean {
  switch (language) {
    case "python": return PYTHON_MODULES.has(name) || name === "_typeshed";
    case "go": return !name.split("/")[0]!.includes(".");
    case "rust": return /^(?:std|core|alloc|proc_macro|test)$/.test(name);
    case "java": case "kotlin": return /^(?:javax?|kotlin|jdk|sun)(?:\.|$)/.test(name);
    case "csharp": return /^System(?:\.|$)/.test(name);
    case "swift": return APPLE_MODULES.test(name);
    case "ruby": return RUBY_MODULES.has(name);
    case "c": case "cpp": return !/\.h(?:pp|xx)?$/.test(name) ? !name.includes("/") && /^c?[a-z_]+$/.test(name) && CPP_HEADERS.has(name) : C_HEADERS.test(name);
    case "php": return false;
    default: return name.startsWith("node:");
  }
}

/** Resolve `target` against a directory; null when it climbs out of the repository. */
export function joinPath(directory: string, target: string): string | null {
  const out = directory ? directory.split("/") : [];
  for (const segment of target.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") { if (!out.length) return null; out.pop(); } else out.push(segment);
  }
  return out.join("/");
}

function ancestors(directory: string): string[] {
  const out = [directory];
  for (let at = directory; at; at = directoryOf(at)) out.push(directoryOf(at));
  return out;
}

/** How many leading directories two paths share. */
function shared(left: string, right: string): number {
  const a = left.split("/"), b = right.split("/");
  let count = 0;
  while (count < a.length - 1 && count < b.length - 1 && a[count] === b[count]) count += 1;
  return count;
}

/** The candidate nearest to `from` in the tree; ties go to the shorter, then alphabetically first path. */
function nearest(from: string, paths: readonly string[]): string {
  return [...paths].sort((a, b) => shared(from, b) - shared(from, a) || a.length - b.length || (a < b ? -1 : 1))[0]!;
}

export interface ResolverInput {
  /** Every path the source listed. */
  paths: Iterable<string>;
  manifests: readonly Manifest[];
  /** What has been read so far: compiler settings are looked up here, and packages and namespaces are learned from it. */
  read: (path: string) => string | undefined;
  facts: Iterable<readonly [path: string, language: string | null, facts: FileFacts]>;
}

export function createResolver(input: ResolverInput): Resolver {
  const listed = new Set(input.paths);
  const { manifests, read } = input;
  /** Listed files by base name, for lookups by the tail of a path. */
  const byName = new Map<string, string[]>();
  const goFiles = new Map<string, string[]>();
  for (const path of [...listed].sort()) {
    const name = baseName(path);
    const same = byName.get(name);
    if (same) same.push(path); else byName.set(name, [path]);
    if (path.endsWith(".go") && !path.endsWith("_test.go")) { const dir = directoryOf(path); const files = goFiles.get(dir); if (files) files.push(path); else goFiles.set(dir, [path]); }
  }
  const settingsNames = [...byName.keys()].filter((name) => /^tsconfig(?:[.-][\w-]+)*\.json$/.test(name));
  const endingWith = (tail: string): string[] => (byName.get(baseName(tail)) ?? []).filter((path) => path === tail || path.endsWith(`/${tail}`));

  const npmByDir = new Map<string, Manifest>();
  const npmByName = new Map<string, Manifest>();
  for (const manifest of manifests) {
    if (manifest.kind !== "npm") continue;
    npmByDir.set(manifest.dir, manifest);
    const same = manifest.name ? npmByName.get(manifest.name) : undefined;
    // An example may reuse the name of the package it shows; the one nearest the root is the package.
    if (manifest.name && (!same || manifest.dir.length < same.dir.length)) npmByName.set(manifest.name, manifest);
  }

  // ---- TypeScript and JavaScript ----

  const scriptFile = (base: string, wantDirectory = true): string | null => {
    if (base && listed.has(base)) return base;
    const compiled = /^(.*)\.([cm]?)js(x?)$/.exec(base);
    if (compiled) {
      for (const extension of [`.${compiled[2]}ts${compiled[3]}`, ".ts", ".tsx", `.d.${compiled[2]}ts`]) if (listed.has(compiled[1]! + extension)) return compiled[1]! + extension;
    }
    if (base) for (const extension of SCRIPT_EXTENSIONS) if (listed.has(base + extension)) return base + extension;
    if (!wantDirectory) return null;
    const manifest = npmByDir.get(base);
    const main = manifest && packageFile(manifest);
    if (main) return main;
    for (const extension of SCRIPT_EXTENSIONS) { const index = `${base ? `${base}/` : ""}index${extension}`; if (listed.has(index)) return index; }
    return null;
  };

  /** Which folder of a package holds the sources of which compiled one, as its compiler settings say. */
  const compiled = new Map<string, Array<{ out: string; root: string }>>();
  const compiledIn = (directory: string): Array<{ out: string; root: string }> => {
    const known = compiled.get(directory);
    if (known) return known;
    const found = settingsNames.flatMap((name) => {
      const json = parseLooseJson(read(joinPath(directory, name)!) ?? "null") as { include?: unknown; compilerOptions?: { outDir?: unknown; rootDir?: unknown } } | null;
      const { outDir, rootDir } = json?.compilerOptions ?? {};
      const root = typeof rootDir === "string" ? rootDir : Array.isArray(json?.include) && json.include.length === 1 && typeof json.include[0] === "string" ? json.include[0].replace(/\/?\*.*$/, "") : null;
      const [out, from] = [outDir, root].map((path) => typeof path === "string" ? joinPath("", path) : null);
      return out && from ? [{ out, root: from }] : [];
    });
    compiled.set(directory, found);
    return found;
  };

  /** Build output is rarely committed, so `dist/x.js` is looked for where its source would be. */
  const declaredFile = (manifest: Manifest, target: string): string | null => {
    const tail = joinPath("", target);
    if (tail === null) return null;
    const flat = tail.replace(/^(?:\.?dist|distribution|build|out|lib|esm|cjs|es|output|umd)\/(?:(?:esm|cjs|es|mjs|types|node|browser|umd|src)\/)*/, "");
    const said = compiledIn(manifest.dir).filter(({ out }) => tail.startsWith(`${out}/`)).map(({ out, root }) => `${root}${tail.slice(out.length)}`);
    for (const candidate of new Set([tail, ...said, ...(flat !== tail ? [`src/${flat}`, flat, `lib/${flat}`, `source/${flat}`] : [])])) {
      const bare = candidate.replace(/\.d\.([cm]?)ts$/, ".$1js").replace(/\.(?:min|umd|prod|production|development)\.js$/, ".js");
      const found = scriptFile(joinPath(manifest.dir, bare) ?? "", bare !== "");
      if (found) return found;
    }
    return null;
  };

  /** Every file an `exports` value may mean, best condition first. */
  const conditional = (value: unknown, depth = 0): string[] => {
    if (typeof value === "string") return [value];
    if (Array.isArray(value)) return depth < 6 ? value.flatMap((item) => conditional(item, depth + 1)) : [];
    if (typeof value !== "object" || value === null || depth > 5) return [];
    const record = value as Record<string, unknown>;
    return Object.keys(record).sort((a, b) => (CONDITIONS.indexOf(a) + 100) % 100 - (CONDITIONS.indexOf(b) + 100) % 100).flatMap((key) => conditional(record[key], depth + 1));
  };
  /** Look a key such as "./utils" up in an `exports` or `imports` map, with `*` patterns. */
  const mapped = (map: unknown, key: string): string[] => {
    if (typeof map !== "object" || map === null || Array.isArray(map)) return key === "." ? conditional(map) : [];
    const record = map as Record<string, unknown>;
    const isKeyed = Object.keys(record).some((name) => name.startsWith(".") || name.startsWith("#"));
    if (!isKeyed) return key === "." ? conditional(record) : [];
    if (Object.hasOwn(record, key)) return conditional(record[key]);
    for (const [pattern, value] of Object.entries(record)) {
      const star = pattern.indexOf("*");
      if (star < 0 || !key.startsWith(pattern.slice(0, star)) || !key.endsWith(pattern.slice(star + 1)) || key.length < pattern.length - 1) continue;
      const middle = key.slice(star, key.length - (pattern.length - star - 1));
      return conditional(value).map((target) => target.replaceAll("*", middle));
    }
    return [];
  };

  const packageFiles = new Map<Manifest, string | null>();
  const packageFile = (manifest: Manifest): string | null => {
    const known = packageFiles.get(manifest);
    if (known !== undefined) return known;
    packageFiles.set(manifest, null);
    const find = (): string | null => {
      if (manifest.kind === "npm") {
        for (const target of [...mapped(manifest.exports, "."), ...manifest.entries.filter((entry) => entry.kind === "exports").map((entry) => entry.target)]) { const found = declaredFile(manifest, target); if (found) return found; }
        for (const base of ["src/index", "index", "lib/index", "src/main"]) { const found = scriptFile(joinPath(manifest.dir, base)!, false); if (found) return found; }
        return null;
      }
      const at = (tail: string) => { const path = joinPath(manifest.dir, tail)!; return listed.has(path) ? path : null; };
      if (manifest.kind === "cargo") { const lib = manifest.entries.find((entry) => entry.kind === "exports"); return (lib && at(lib.target)) ?? at("src/lib.rs"); }
      if (manifest.kind === "python") { const name = manifest.name?.toLowerCase().replace(/[-.]+/g, "_") ?? ""; return at(`src/${name}/__init__.py`) ?? at(`${name}/__init__.py`) ?? at(`src/${name}.py`) ?? at(`${name}.py`); }
      if (manifest.kind === "gem") return manifest.entries.map((entry) => at(entry.target)).find((found) => found !== null) ?? null;
      return null;
    };
    const found = find();
    packageFiles.set(manifest, found);
    return found;
  };

  interface Aliases { base: string | null; patterns: Array<{ prefix: string; suffix: string; targets: string[] }> }
  const settings = new Map<string, Aliases | null>();
  const readSettings = (path: string, depth = 0): Aliases | null => {
    const known = settings.get(path);
    if (known !== undefined) return known;
    settings.set(path, null);
    const json = parseLooseJson(read(path) ?? "null") as { extends?: unknown; references?: unknown; compilerOptions?: { baseUrl?: unknown; paths?: unknown } } | null;
    if (typeof json !== "object" || json === null) return null;
    const dir = directoryOf(path);
    const options = typeof json.compilerOptions === "object" && json.compilerOptions !== null ? json.compilerOptions : {};
    const own: Aliases = { base: typeof options.baseUrl === "string" ? joinPath(dir, options.baseUrl) : null, patterns: [] };
    if (typeof options.paths === "object" && options.paths !== null) {
      for (const [pattern, targets] of Object.entries(options.paths as Record<string, unknown>)) {
        const star = pattern.indexOf("*");
        const found = (Array.isArray(targets) ? targets : []).flatMap((target) => { const joined = typeof target === "string" ? joinPath(own.base ?? dir, target) : null; return joined === null ? [] : [joined]; });
        own.patterns.push({ prefix: star < 0 ? pattern : pattern.slice(0, star), suffix: star < 0 ? "\0" : pattern.slice(star + 1), targets: found });
      }
    }
    const parents = [json.extends].flat().filter((parent): parent is string => typeof parent === "string");
    const linked = Array.isArray(json.references) ? json.references.flatMap((item: unknown) => typeof (item as { path?: unknown })?.path === "string" ? [(item as { path: string }).path] : []) : [];
    for (const parent of depth < 6 ? [...parents, ...linked] : []) {
      const joined = parent.startsWith(".") ? joinPath(dir, parent) : endingWith(parent.split("/").slice(-1)[0]!.replace(/(?:\.json)?$/, ".json"))[0] ?? null;
      const file = joined === null ? undefined : [joined, `${joined}.json`, `${joined}/tsconfig.json`].find((candidate) => listed.has(candidate));
      const more = file ? readSettings(file, depth + 1) : null;
      if (more) { own.base ??= more.base; if (!own.patterns.length || linked.includes(parent)) own.patterns.push(...more.patterns); }
    }
    settings.set(path, own);
    return own;
  };
  const aliasesFor = (from: string): Aliases[] => ancestors(directoryOf(from)).flatMap((dir) =>
    ["tsconfig.json", "jsconfig.json", "tsconfig.base.json", "tsconfig.app.json"].flatMap((name) => { const path = dir ? `${dir}/${name}` : name; const found = listed.has(path) ? readSettings(path) : null; return found && (found.patterns.length || found.base !== null) ? [found] : []; }));

  const packageName = (specifier: string) => specifier.split("/").slice(0, specifier.startsWith("@") ? 2 : 1).join("/");

  const resolveScript = (from: string, fact: ImportFact): Resolution => {
    const specifier = fact.specifier.replace(/(?<!^)[?#].*$/, "");
    const one = (path: string): Resolution => ({ matches: [{ path, names: fact.names }] });
    if (/^\.{0,2}\/|^\.{1,2}$/.test(specifier)) {
      // A leading slash means the web root: the app's own directory, or the public files beside it.
      const bases = specifier.startsWith("/") ? ancestors(directoryOf(from)).flatMap((dir) => [dir, dir ? `${dir}/public` : "public"]) : [directoryOf(from)];
      for (const base of bases) { const joined = joinPath(base, specifier); const found = joined === null ? null : scriptFile(joined); if (found) return one(found); }
      // A command that starts the compiled program, `../dist/cli.js`, is there for the source it was compiled from.
      const built = specifier.startsWith("/") ? null : joinPath(directoryOf(from), specifier);
      const owner = built === null ? undefined : ancestors(directoryOf(built)).map((dir) => npmByDir.get(dir)).find((manifest) => manifest !== undefined);
      const tail = owner ? built!.slice(owner.dir ? owner.dir.length + 1 : 0) : "";
      // So is `../lib` in a test, where that is what the package gives to those who install it.
      const isOffered = () => owner!.kind === "npm" && [...mapped(owner!.exports, "."), ...owner!.entries.filter((entry) => entry.kind === "exports").map((entry) => entry.target)]
        .some((target) => { const path = joinPath("", target); return path !== null && [path, path.replace(/\.[cm]?js$/, ""), path.replace(/\/index\.[cm]?js$/, "")].includes(tail); });
      const source = !tail ? null : /^(?:\.?dist|build|out)\//.test(tail) ? declaredFile(owner!, tail) : isOffered() ? packageFile(owner!) : null;
      return source ? one(source) : { matches: [], missing: true };
    }
    const home = ancestors(directoryOf(from)).map((dir) => npmByDir.get(dir)).find((manifest) => manifest !== undefined);
    if (specifier.startsWith("#")) {
      for (const target of home ? mapped(home.imports, specifier) : []) { const found = declaredFile(home!, target); if (found) return one(found); }
    }
    for (const { base, patterns } of aliasesFor(from)) {
      const fitting = patterns.filter(({ prefix, suffix }) => suffix === "\0" ? specifier === prefix : specifier.startsWith(prefix) && specifier.endsWith(suffix) && specifier.length >= prefix.length + suffix.length).sort((a, b) => b.prefix.length - a.prefix.length);
      for (const { prefix, suffix, targets } of fitting) for (const target of targets) {
        const found = scriptFile(suffix === "\0" ? target : target.replace("*", specifier.slice(prefix.length, specifier.length - suffix.length)));
        if (found) return one(found);
      }
      const plain = base === null ? null : joinPath(base, specifier);
      const found = plain ? scriptFile(plain) : null;
      if (found) return one(found);
    }
    const name = packageName(specifier);
    const local = npmByName.get(name);
    if (local) {
      const rest = specifier.slice(name.length + 1);
      if (!rest) { const found = packageFile(local); if (found) return one(found); }
      for (const target of rest ? [...mapped(local.exports, `./${rest}`), rest, `src/${rest}`, `lib/${rest}`] : []) { const found = declaredFile(local, target); if (found) return one(found); }
      return { matches: [], missing: true };
    }
    if (/^[@~]\//.test(specifier)) {
      for (const dir of ancestors(directoryOf(from))) for (const base of ["src", "app", ""]) { const found = scriptFile(joinPath(dir, `${base}/${specifier.slice(2)}`)!); if (found) return one(found); }
      return { matches: [], missing: true };
    }
    if (specifier.startsWith("#") || !/^(?:@[\w.-]+\/)?[\w.-]+(?::[\w./-]+)?(?:\/|$)/.test(specifier)) return { matches: [] };
    if (NODE_MODULES.has(name)) return { matches: [], external: `node:${specifier}` };
    return { matches: [], external: name.startsWith("node:") ? specifier : name };
  };

  // ---- Python ----

  /** Module files by dotted name, counted from the directory above the outermost package. */
  const pythonModules = new Map<string, string[]>();
  const pythonTops = new Set<string>();
  for (const path of listed) {
    if (!/\.pyi?$/.test(path)) continue;
    let root = directoryOf(path);
    while (root && (listed.has(`${root}/__init__.py`) || listed.has(`${root}/__init__.pyi`))) root = directoryOf(root);
    const dotted = (root ? path.slice(root.length + 1) : path).replace(/\.pyi?$/, "").replace(/\/__init__$|^__init__$/, "").replaceAll("/", ".");
    const top = dotted.split(".")[0]!;
    if (dotted.includes(".") || path.endsWith("/__init__.py")) pythonTops.add(top);
    for (const name of new Set([dotted, path.replace(/\.pyi?$/, "").replace(/\/__init__$/, "").replaceAll("/", ".")])) {
      const same = pythonModules.get(name);
      if (same) same.push(path); else pythonModules.set(name, [path]);
    }
  }
  const pythonFile = (base: string): string | null => [`${base}.py`, `${base}/__init__.py`, `${base}.pyi`, `${base}/__init__.pyi`].find((path) => listed.has(path)) ?? null;
  const resolvePython = (from: string, fact: ImportFact): Resolution => {
    const dots = /^\.+/.exec(fact.specifier)?.[0].length ?? 0;
    let find: (tail: string) => string | null;
    let isLocal = dots > 0;
    if (dots) {
      let base: string | null = directoryOf(from);
      for (let up = 1; up < dots; up += 1) base = base ? directoryOf(base) : null;
      if (base === null) return { matches: [], missing: true };
      const rest = fact.specifier.slice(dots).replaceAll(".", "/");
      const target = joinPath(base, rest)!;
      find = (tail) => pythonFile(joinPath(target, tail)!) ?? (tail || !target ? null : [`${target}/__init__.py`].find((path) => listed.has(path)) ?? null);
    } else {
      const top = fact.specifier.split(".")[0]!;
      find = (tail) => { const files = pythonModules.get(tail ? `${fact.specifier}.${tail}` : fact.specifier); return files ? nearest(from, files) : null; };
      isLocal = pythonTops.has(top) && !PYTHON_MODULES.has(top);
      const here = find("");
      // A top-level script can share its name with a module of the standard library, or with an installed package.
      if (here && !isLocal && (PYTHON_MODULES.has(top) || (directoryOf(here) !== directoryOf(from) && !fact.specifier.includes(".")))) return { matches: [], external: top };
      if (!here && !isLocal && !fact.names.some(({ name }) => name !== "*" && find(name))) return { matches: [], external: top };
    }
    const byPath = new Map<string, ImportedName[]>();
    const take = (path: string, name: ImportedName) => { const names = byPath.get(path); if (names) names.push(name); else byPath.set(path, [name]); };
    const own = find("");
    for (const { name, local } of fact.names) {
      // `from package import module` takes a file, not a name from the package's own file.
      const inner = name === "*" ? null : find(name);
      if (inner && inner !== own) take(inner, { name: "*", local });
      else if (own) take(own, { name, local });
    }
    if (!fact.names.length && own) byPath.set(own, []);
    return byPath.size ? { matches: [...byPath].map(([path, names]) => ({ path, names })) } : { matches: [], missing: true };
  };

  // ---- Go ----

  const goModules = manifests.filter((manifest) => manifest.kind === "go" && manifest.name).sort((a, b) => b.name!.length - a.name!.length || (a.dir < b.dir ? -1 : 1));
  const resolveGo = (from: string, fact: ImportFact): Resolution => {
    const { specifier } = fact;
    const module = goModules.filter(({ name }) => specifier === name || specifier.startsWith(`${name}/`)).sort((a, b) => shared(from, `${b.dir}/x`) - shared(from, `${a.dir}/x`) || b.name!.length - a.name!.length)[0];
    if (!module) {
      const parts = specifier.split("/");
      return { matches: [], external: isStandardLibrary("go", specifier) ? specifier : parts.slice(0, /^(?:github\.com|gitlab\.com|bitbucket\.org|gitea\.com|codeberg\.org|golang\.org)$/.test(parts[0]!) ? 3 : /^(?:gopkg\.in)$/.test(parts[0]!) ? 2 : Math.min(parts.length, 3)).join("/") };
    }
    const files = goFiles.get(joinPath(module.dir, specifier.slice(module.name!.length))!) ?? [];
    return files.length ? { matches: files.map((path) => ({ path, names: fact.names })) } : { matches: [], missing: true };
  };

  // ---- Rust ----

  const crates = manifests.filter((manifest) => manifest.kind === "cargo" && manifest.name).sort((a, b) => b.dir.length - a.dir.length);
  const crateOf = (path: string) => crates.find((crate) => !crate.dir || path.startsWith(`${crate.dir}/`));
  const rustModule = (path: string): { root: string; segments: string[] } | null => {
    if (!path.endsWith(".rs")) return null;
    const home = crateOf(path)?.dir ?? "";
    const tail = home ? path.slice(home.length + 1) : path;
    const parts = tail.replace(/\.rs$/, "").split("/");
    // Each program, test and example is a crate of its own; `src` holds the library and the main program.
    const own = /^(?:src\/bin|tests|examples|benches)$/.exec(parts.slice(0, parts[0] === "src" ? 2 : 1).join("/"))?.[0];
    if (own) {
      const within = parts.slice(own.split("/").length);
      if (within.length === 1) return { root: directoryOf(path), segments: [] };
      const base = joinPath(home, `${own}/${within[0]}`)!;
      if (listed.has(`${base}/main.rs`)) { const rest = within.slice(1); return { root: base, segments: rest.at(-1) === "main" || rest.at(-1) === "mod" ? rest.slice(0, -1) : rest }; }
      return { root: joinPath(home, own)!, segments: within.at(-1) === "mod" ? within.slice(0, -1) : within };
    }
    const root = parts[0] === "src" ? joinPath(home, "src")! : directoryOf(path);
    const rest = parts[0] === "src" ? parts.slice(1) : parts.slice(-1);
    return { root, segments: /^(?:lib|main|mod|build)$/.test(rest.at(-1)!) ? rest.slice(0, -1) : rest };
  };
  const rustFile = (root: string, segments: readonly string[], from: string): string | null => {
    if (!segments.length) {
      const names = /\/main\.rs$/.test(from) ? ["main.rs", "lib.rs"] : ["lib.rs", "main.rs"];
      return listed.has(from) && directoryOf(from) === root && rustModule(from)?.segments.length === 0 ? from : names.map((name) => joinPath(root, name)!).find((path) => listed.has(path)) ?? null;
    }
    const base = joinPath(root, segments.join("/"))!;
    return [`${base}.rs`, `${base}/mod.rs`].find((path) => listed.has(path)) ?? null;
  };
  /** Where a module is that a file names without a path, because `use super::*` brought it in: further out, or in the library of the same package. */
  const outerModule = (from: string, here: { root: string; segments: string[] }, name: string): { root: string; segments: string[]; source: string } | null => {
    const crate = crateOf(from);
    if (!crate || crate.crates?.includes(name) || isStandardLibrary("rust", name)) return null;
    for (let length = here.segments.length - 1; length >= 0; length -= 1) {
      const segments = here.segments.slice(0, length);
      if (rustFile(here.root, [...segments, name], from)) return { root: here.root, segments, source: from };
    }
    const lib = packageFile(crate);
    return lib && rustFile(directoryOf(lib), [name], lib) ? { root: directoryOf(lib), segments: [], source: lib } : null;
  };
  const resolveRust = (from: string, fact: ImportFact): Resolution => {
    const here = rustModule(from) ?? { root: directoryOf(from), segments: [] };
    if (fact.form === "path") {
      // `mod name;` puts the module beside the file, or in a directory named after it.
      const isRoot = /(?:^|\/)(?:mod|lib|main)\.rs$/.test(from) || !here.segments.length;
      const base = isRoot ? directoryOf(from) : from.replace(/\.rs$/, "");
      const found = [`${fact.specifier}.rs`, `${fact.specifier}/mod.rs`].map((tail) => joinPath(base, tail)!).find((path) => listed.has(path));
      return found ? { matches: [{ path: found, names: fact.names }] } : { matches: [], missing: true };
    }
    const path = fact.specifier ? fact.specifier.split("::") : [];
    let { root } = here;
    let segments = [...here.segments];
    let source = from;
    let isLocal = true;
    const first = path[0];
    if (first === "crate") { path.shift(); segments = []; }
    else if (first === "self") path.shift();
    else if (first === "super") while (path[0] === "super") { path.shift(); segments.pop(); }
    else {
      const crate = crates.filter((manifest) => manifest.name!.replace(/-/g, "_") === (first ?? fact.names[0]?.name)).sort((a, b) => a.dir.length - b.dir.length)[0];
      const lib = crate && packageFile(crate);
      if (lib) { if (first) path.shift(); root = directoryOf(lib); segments = []; source = lib; }
      // Since the 2018 edition a bare path starts with a name the current module knows, or names another crate.
      else if (!first || !rustFile(root, [...segments, first], from)) {
        const outer = first ? outerModule(from, here, first) : null;
        if (outer) ({ root, segments, source } = outer); else isLocal = false;
      }
    }
    if (!isLocal) return { matches: [], external: first ?? fact.names[0]?.name ?? "" };
    const byPath = new Map<string, ImportedName[]>();
    const names = fact.names.length ? fact.names : [{ name: "*", local: "*" }];
    for (const { name, local } of names) {
      const full = [...segments, ...path];
      const inner = name === "*" ? null : rustFile(root, [...full, name], source);
      let found = inner;
      let taken = inner ? "*" : name;
      // Walk back to the module file that holds the item; what is left of the path is a type or an inline module.
      for (let length = full.length; !found && length >= 0; length -= 1) { found = rustFile(root, full.slice(0, length), source); if (found && length < full.length && !inner) taken = full[length]!; }
      if (!found) continue;
      const list = byPath.get(found);
      if (list) list.push({ name: taken, local }); else byPath.set(found, [{ name: taken, local }]);
    }
    return byPath.size ? { matches: [...byPath].map(([target, list]) => ({ path: target, names: list })) } : { matches: [], missing: true };
  };

  // ---- Languages whose packages and namespaces are declared in the files ----

  const spaces = new Map<string, { all: string[]; names: Map<string, string[]> }>();
  for (const [path, language, facts] of input.facts) {
    if (facts.package === undefined || !language || !["java", "kotlin", "csharp", "php"].includes(language)) continue;
    let space = spaces.get(facts.package);
    if (!space) spaces.set(facts.package, space = { all: [], names: new Map() });
    space.all.push(path);
    for (const { name, parent, kind } of facts.symbols) {
      // A Kotlin extension is listed under the type it extends, and imported by its own name.
      if (parent && !(language === "kotlin" && kind === "method" && !facts.symbols.some((symbol) => symbol.name === parent && !symbol.parent))) continue;
      const files = space.names.get(name);
      if (!files) space.names.set(name, [path]); else if (!files.includes(path)) files.push(path);
    }
  }
  const inPackage = (space: string, name?: string): readonly string[] => { const found = spaces.get(space); return (name === undefined ? found?.all : found?.names.get(name)) ?? []; };
  const resolveQualified = (from: string, language: string, fact: ImportFact): Resolution => {
    const separator = language === "php" ? "\\" : ".";
    const parts = fact.specifier.split(separator);
    if (fact.form === "wildcard") {
      if (spaces.has(fact.specifier)) return { matches: inPackage(fact.specifier).map((path) => ({ path, names: fact.names })) };
      // `import static a.b.Type.*` names a type.
      const files = inPackage(parts.slice(0, -1).join(separator), parts.at(-1));
      if (files.length) return { matches: [{ path: nearest(from, files), names: [{ name: parts.at(-1)!, local: parts.at(-1)! }] }] };
    } else {
      for (let length = parts.length - 1; length > 0; length -= 1) {
        const files = inPackage(parts.slice(0, length).join(separator), parts[length]);
        if (files.length) return { matches: [{ path: nearest(from, files), names: [{ name: parts[length]!, local: length === parts.length - 1 ? fact.names[0]?.local ?? parts[length]! : parts[length]! }] }] };
      }
      const file = endingWith(`${parts.join("/")}.${language === "kotlin" ? "kt" : language === "java" ? "java" : "php"}`)[0];
      if (file) return { matches: [{ path: file, names: fact.names }] };
    }
    const top = parts.slice(0, 2).join(separator);
    const isLocal = [...spaces.keys()].some((space) => space === fact.specifier || space.startsWith(`${fact.specifier}${separator}`));
    if (isLocal) return { matches: [] };
    if (language === "php") return { matches: [], external: top };
    // The package, without the type at the end: `org.junit.jupiter.api`.
    const packages = language === "csharp" ? parts : parts.filter((part, at) => at === 0 || /^[a-z]/.test(part));
    return { matches: [], external: packages.slice(0, 3).join(".") };
  };

  // ---- Paths written out: C and C++ headers, Ruby, shell, PHP includes ----

  const directoryNames = new Set([...listed].flatMap((path) => directoryOf(path).split("/")));
  /** A header of another library: `openssl/ssl.h` is "openssl", `zlib.h` keeps its name. */
  const headerOwner = (header: string): string => C_HEADERS.test(header) || !header.includes("/") ? header : header.split("/")[0]!;

  /** The scripts whose names begin alike, of which a program runs the one it is asked for: `adr` starts `adr-new` and `adr-list`. They lie together, beside it or in another folder. */
  const scriptsNamed = (from: string, head: string): string[] => {
    const folders = new Map<string, string[]>();
    for (const path of listed) {
      const name = baseName(path);
      if (path === from || !name.startsWith(head) || !/^[^.]+(?:\.(?:ba|z)?sh)?$/.test(name)) continue;
      const known = folders.get(directoryOf(path));
      if (known) known.push(path); else folders.set(directoryOf(path), [path]);
    }
    const all = [...folders].filter(([, paths]) => paths.length > 1).sort(([a, one], [b, two]) => Number(b === directoryOf(from)) - Number(a === directoryOf(from)) || two.length - one.length || compareText(a, b));
    return (all[0]?.[1] ?? []).sort(compareText).slice(0, MOST_ALIKE);
  };

  const resolvePath = (from: string, language: string, fact: ImportFact): Resolution => {
    const { specifier } = fact;
    const one = (path: string): Resolution => path === from ? { matches: [] } : { matches: [{ path, names: fact.names }] };
    const suffixes = language === "ruby" ? ["", ".rb"] : language === "shell" ? ["", ".sh", ".bash"] : [""];
    if (language === "shell" && specifier.endsWith("*")) return { matches: scriptsNamed(from, specifier.slice(0, -1)).map((path) => ({ path, names: [] })) };
    if (language === "c" || language === "cpp" || fact.form === "path") {
      for (const base of ancestors(directoryOf(from))) {
        for (const suffix of suffixes) { const joined = joinPath(base, specifier + suffix); if (joined && listed.has(joined)) return one(joined); }
        if (fact.form === "path" && language !== "c" && language !== "cpp" && language !== "shell") break;
      }
    }
    for (const suffix of suffixes) {
      const found = specifier.includes("..") ? [] : endingWith(specifier + suffix);
      if (language === "ruby" && fact.form === "module") {
        const onLoadPath = found.filter((path) => path === specifier + suffix || path.endsWith(`lib/${specifier}${suffix}`));
        if (onLoadPath.length) return one(nearest(from, onLoadPath));
      } else if (found.length && (fact.form === "path" || specifier.includes("/"))) return one(nearest(from, found));
    }
    const isHeader = language === "c" || language === "cpp";
    // A quoted header from a directory this repository does not have belongs to a library fetched when it is built.
    if (isHeader && (fact.form !== "path" || C_HEADERS.test(specifier) || (/^\w[\w-]*\//.test(specifier) && !directoryNames.has(specifier.split("/")[0]!)))) return { matches: [], external: headerOwner(specifier) };
    if (fact.form === "path") return language === "shell" ? { matches: [] } : { matches: [], missing: true };
    return { matches: [], external: language === "ruby" ? specifier.split("/")[0]! : specifier };
  };

  return {
    packageFile, declaredFile, inPackage, rustModule,
    resolve(from, language, fact) {
      switch (language) {
        case "typescript": case "javascript": case "vue": case "svelte": case "astro": return resolveScript(from, fact);
        // A page may well load a file that only exists once the app is built, which is nothing to report.
        case "html": return { matches: resolveScript(from, fact).matches };
        case "python": return resolvePython(from, fact);
        case "go": return resolveGo(from, fact);
        case "rust": return resolveRust(from, fact);
        case "java": case "kotlin": case "csharp": return resolveQualified(from, language, fact);
        case "php": return fact.form === "path" ? resolvePath(from, language, fact) : resolveQualified(from, language, fact);
        case "swift": return { matches: [], external: fact.specifier.split(".")[0]! };
        default: return resolvePath(from, language, fact);
      }
    },
  };
}
