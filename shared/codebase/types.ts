/**
 * The codebase-learning contract: one deterministic index of a repository at a
 * pinned commit, and the teaching documents derived from it.
 *
 * Everything here is plain JSON. Nothing in this package calls a model; text a
 * model writes about a repository is checked against these documents with
 * `checkCitation` and `verifyQuote` before a learner sees it.
 */
import type { UiQuestion } from "../../packages/learner-contracts/src/ui.js";

export const CODEBASE_SCHEMA_VERSION = 1 as const;
/**
 * Bumped whenever a change can alter what is made of unchanged input: the index, and also the tour and the questions.
 * Copies of an older version are made again when a learner looks for something newer, and the gallery when it is built.
 */
export const CODEBASE_ANALYSER_VERSION = 3 as const;

export const FILE_CATEGORIES = ["source", "test", "config", "docs", "build", "generated", "vendored", "binary", "lockfile", "asset"] as const;
export type FileCategory = typeof FILE_CATEGORIES[number];
/** Categories whose text is read and analysed; files in the others are recorded as skipped. */
export const ANALYSED_CATEGORIES = ["source", "test", "config", "docs", "build"] as const;
export type AnalysedCategory = typeof ANALYSED_CATEGORIES[number];

export const SYMBOL_KINDS = ["function", "method", "class", "interface", "struct", "enum", "trait", "type", "constant", "variable", "module", "macro", "heading"] as const;
export type SymbolKind = typeof SYMBOL_KINDS[number];

export const SKIP_REASONS = ["generated", "vendored", "lockfile", "binary", "asset", "link", "too-large", "over-file-budget", "over-byte-budget", "unreadable"] as const;
/** Why a listed file was not analysed. `link` covers symbolic links and submodules, which are never followed. */
export type SkipReason = typeof SKIP_REASONS[number];

/** Where Keating can read public repositories. `forge.ts` holds each one's name and words. */
export const FORGE_KINDS = ["github", "tangled", "radicle"] as const;
export type ForgeKind = typeof FORGE_KINDS[number];

/** Which repository and commit an index describes. Holds only facts the commit fixes. */
export interface RepoIdentity {
  kind: ForgeKind | "local" | "memory";
  /**
   * GitHub account, or Tangled handle. Null on Radicle, where a repository
   * belongs to no single account, for in-memory sources, and for local ones
   * that were not cloned from GitHub or Tangled.
   */
  owner: string | null;
  /**
   * The forge's permanent id of the repository, which a new name or owner does
   * not change: `rad:z…` on Radicle, the repository's own `did:plc:…` on Tangled.
   * Always there for those two, never for the others.
   */
  id?: string;
  /** Repository name, or the directory name for a local source that was not cloned from GitHub or Tangled. */
  name: string;
  /** The pinned commit (40 hex digits, or 64 in a repository made with SHA-256), or an id worked out from the contents when no commit holds them. */
  sha: string;
  /** Directory the index is limited to, without slashes at either end; "" for the whole repository. */
  subpath: string;
  /** ISO-8601 time of the pinned commit, when the source knows it. */
  committedAt: string | null;
  /** Present when a local working tree had uncommitted changes. `sha` then stands for its contents, and not for a commit. */
  dirty?: true;
}

/** The budgets an index was built under, recorded so a reader can explain what is missing. */
export interface IndexLimits {
  /** Most files to read and analyse. */
  maxFiles: number;
  /** Larger files are skipped. */
  maxFileBytes: number;
  /** Most bytes of file text to read in total. */
  maxTotalBytes: number;
  /** Target size of the serialised index; the least important symbols are dropped to fit it. */
  maxIndexBytes: number;
}

export interface IndexedSymbol {
  name: string;
  kind: SymbolKind;
  /** Line of the declaration, 1-based. */
  line: number;
  /** Last line of the declaration, inclusive. */
  endLine: number;
  /**
   * Present when the file offers the symbol to others, by its language's own rule: `export`, `pub`,
   * `public`, a capital letter in Go, no leading underscore in Python, not `static` in C.
   */
  exported?: true;
  /** Enclosing class, impl, trait, namespace, object or parent heading. */
  parent?: string;
  /** The declaration head on one line, at most 160 characters; absent when it adds nothing to `name`, or when the index was trimmed to its size limit. */
  signature?: string;
  /** First sentence of the leading doc comment, at most 160 characters; trimmed away together with `signature`. */
  doc?: string;
  /** How many other analysed files take this symbol by name. */
  uses?: number;
}

/** One edge of the file graph, stored on the file that depends on the other. */
export interface FileEdge {
  /** Index into `CodebaseIndex.files`. */
  to: number;
  /** Line of the import statement, or of the first reference when `reference` is set. */
  line: number;
  /** Names taken from the target, as the target spells them; at most 8. */
  names?: string[];
  /** Set when no import statement names the file: same-package Go, Java, C# or Swift code, C calls, and the like. */
  reference?: true;
  /**
   * Set when the edge puts neither file above the other: an import of types alone, a Rust module line
   * that only declares or passes on the other file, or an import put off until a function runs
   * because it would close a circle. Layers, cycles and hot paths leave these out.
   */
  loose?: true;
  /** Set beside `loose` for the last of these. Of the file where a program starts it is followed: that one does run. */
  late?: true;
}

export interface IndexedFile {
  /** Repository-relative path with forward slashes. `files` is sorted by it. */
  path: string;
  category: AnalysedCategory;
  /** Language id such as "typescript" or "python"; null when unrecognised. */
  language: string | null;
  /** Size in bytes. */
  size: number;
  lines: number;
  /** Lines holding code. Blank lines are `lines - code - comments`. */
  code: number;
  /** Lines holding only comment text. */
  comments: number;
  /** Branch points (conditionals, loops, boolean operators, case arms) plus one. */
  complexity: number;
  /** First 16 hex digits of the SHA-256 of the file text with line endings normalised to "\n". */
  hash: string;
  /** Index into `CodebaseIndex.modules`. */
  module: number;
  /** PageRank in parts per million over which files use what others declare, seen past files that only re-export. */
  rank: number;
  /** 0 for files that depend on nothing in the repository; dependants sit above what they use. Files in one cycle share a layer. */
  layer: number;
  /** First sentence of the file-level doc comment. */
  summary?: string;
  symbols: IndexedSymbol[];
  /** How many symbols were dropped to respect `limits.maxIndexBytes`; `analyseFile` returns them all. */
  symbolsOmitted?: number;
  /** Files in this repository that this file depends on, sorted by line then target. */
  imports: FileEdge[];
  /** External packages and standard-library modules imported, sorted and unique. */
  external?: string[];
  /** Specifiers that look internal but resolve to no analysed file. */
  unresolved?: string[];
  /** For tests: the source files exercised, by import or naming convention, closest match first. */
  covers?: number[];
}

export interface SkippedGroup {
  reason: SkipReason;
  count: number;
  bytes: number;
  /** Up to 40 paths in path order; `count` says how many there were. */
  paths: string[];
}

export const MODULE_KINDS = ["source", "test", "docs", "example", "config"] as const;
export type ModuleKind = typeof MODULE_KINDS[number];

/** Where a module's `purpose` came from. "derived" means it was composed from the module's own symbols. */
export type PurposeSource = "manifest" | "readme" | "doc-comment" | "derived";

/** A directory cluster of analysed files. */
export interface ModuleInfo {
  /** Directory path; "." for the repository root. Unique, and the module's id. */
  path: string;
  name: string;
  kind: ModuleKind;
  /** One line saying what the module is for. */
  purpose: string;
  purposeSource: PurposeSource;
  /** Number of analysed files. */
  files: number;
  lines: number;
  /** Languages by line count, largest first, at most three. */
  languages: string[];
  /** Modules this one depends on, with the number of file edges behind each, strongest first. */
  dependsOn: Array<{ to: number; edges: number }>;
  /** 0 for modules that depend on no other module. */
  layer: number;
  /** The module's most central files, at most five (indexes into `files`). */
  keyFiles: number[];
}

export const ENTRY_POINT_KINDS = ["bin", "main-function", "script", "convention", "exports"] as const;
/**
 * How an entry point was found: a declared command (`bin`), a `main` function,
 * a file run by a manifest script, a framework convention, or the file a
 * library's users import (`exports`).
 */
export type EntryPointKind = typeof ENTRY_POINT_KINDS[number];

export interface EntryPoint {
  /** Index into `files`. */
  file: number;
  kind: EntryPointKind;
  /** The command, package, script or convention name. */
  name: string;
  /** The evidence, for example "package.json declares the `keating` command". */
  reason: string;
  /** Line of the entry symbol when one was found. */
  line?: number;
}

/** A chain of real edges from an entry point through the most central files it reaches. */
export interface HotPath {
  /** Index into `entryPoints`. */
  entry: number;
  /** File indexes; each depends on the next. */
  files: number[];
}

export const MANIFEST_KINDS = ["npm", "cargo", "go", "python", "maven", "gradle", "composer", "gem", "swiftpm", "dotnet"] as const;

export interface PackageManifest {
  /** Path of the manifest file. */
  path: string;
  kind: typeof MANIFEST_KINDS[number];
  name: string | null;
  description: string | null;
}

export interface LanguageShare {
  language: string;
  files: number;
  lines: number;
}

export interface IndexStats {
  /** Files the source listed, before selection. */
  listedFiles: number;
  listedBytes: number;
  analysedFiles: number;
  analysedBytes: number;
  /** Lines in analysed source and test files. */
  lines: number;
  /** Symbols found, including any dropped to respect `limits.maxIndexBytes`. */
  symbols: number;
  /** Edges of the file graph. */
  edges: number;
  /** Import cycles (strongly connected groups of two or more files). */
  cycles: number;
  /** Analysed source and test files by language, most lines first. */
  languages: LanguageShare[];
}

export interface CodebaseIndex {
  schemaVersion: typeof CODEBASE_SCHEMA_VERSION;
  analyser: number;
  repo: RepoIdentity;
  limits: IndexLimits;
  stats: IndexStats;
  /** Title and opening sentence of the root README. */
  readme: { path: string; title: string; summary: string } | null;
  /** The licence file, with the SPDX id its text matches; `spdx` is null when the text is not recognised. */
  license: { path: string; spdx: string | null } | null;
  packages: PackageManifest[];
  /** Every analysed file, sorted by path. */
  files: IndexedFile[];
  /** What was left out and why, one group per reason. */
  skipped: SkippedGroup[];
  modules: ModuleInfo[];
  /** Best first. */
  entryPoints: EntryPoint[];
  /** The first is the main path through the project. */
  hotPaths: HotPath[];
  /** The largest import cycles, each a sorted list of file indexes; at most 20. */
  cycles: number[][];
  /** External packages by number of importing source files, most used first; at most 60. Standard-library modules are left out. */
  dependencies: Array<{ name: string; files: number }>;
}

/** Text of the analysed files by path, as `buildCodebaseIndex` returns it. A partial map is allowed. */
export type FileTexts = ReadonlyMap<string, string>;

export const INDEX_PHASES = ["resolving", "listing", "fetching", "analysing", "linking"] as const;
/**
 * What `buildCodebaseIndex` is doing, in this order: finding the commit, reading
 * the file list, reading file text, parsing it, and connecting the files.
 */
export type IndexPhase = typeof INDEX_PHASES[number];

/** One progress report. Counts never go down within a phase. */
export interface IndexProgress {
  phase: IndexPhase;
  /** Files finished and expected in this phase; both 0 while `resolving` and `listing`. */
  filesDone: number;
  filesTotal: number;
  /** Bytes of file text read so far, and expected in all; both 0 until the file list is known. */
  bytesDone: number;
  bytesTotal: number;
}

/**
 * Evidence: a line range of one file at one commit. `excerptHash` is the first
 * 16 hex digits of the SHA-256 of those lines joined with "\n".
 */
export interface Citation {
  path: string;
  /** 1-based, inclusive. */
  startLine: number;
  endLine: number;
  sha: string;
  excerptHash: string;
}

/** Which index a derived document was built from. */
export interface IndexReference {
  owner: string | null;
  name: string;
  sha: string;
}

export const TOUR_STOP_KINDS = ["orientation", "layout", "entry", "spine", "module", "cross-cutting", "tests", "change"] as const;
export type TourStopKind = typeof TOUR_STOP_KINDS[number];

export interface TourEdge {
  /** Id of the stop this edge leads to. */
  to: string;
  /** What connects the two stops, for example "calls `loadConfig`". */
  via: string;
  /** Line in this stop's file where the connection is written, when there is one. */
  line?: number;
}

export interface TourStop {
  /** Stable across re-indexing while the stop's kind, path and lead symbol stay the same. */
  id: string;
  kind: TourStopKind;
  title: string;
  path: string;
  startLine: number;
  endLine: number;
  /** Names of the symbols inside the cited range, lead symbol first. */
  symbols: string[];
  /** What to look at here and why it matters, derived from the index. Markdown with code spans only. */
  why: string;
  /** Module path (`ModuleInfo.path`). */
  module: string;
  /** Ids of stops to visit first. */
  prerequisites: string[];
  /** Where to go from here, along real edges of the graph. */
  next: TourEdge[];
  citation: Citation;
  /** The cited lines, at most 40; shorter than the cited range when that is longer. */
  excerpt: string;
}

export interface CodebaseTour {
  schemaVersion: typeof CODEBASE_SCHEMA_VERSION;
  repo: IndexReference;
  stops: TourStop[];
}

/** `why` asks for the reason behind something. People's own words settle it; code settles all the others. */
export const QUESTION_KINDS = ["locate", "structure", "trace", "read", "bug-hunt", "why"] as const;
export type QuestionKind = typeof QUESTION_KINDS[number];
export const QUESTION_DIFFICULTIES = ["easy", "medium", "hard"] as const;
export type QuestionDifficulty = typeof QUESTION_DIFFICULTIES[number];

/** The shared question model, limited to the kinds this package emits. All of them grade automatically. */
export type CodebaseQuestionPayload = UiQuestion & {
  kind: "multiple_choice" | "multi_select" | "ordering" | "matching";
};

export const MUTATION_OPERATORS = ["flipped-comparison", "off-by-one", "swapped-arguments", "negated-condition", "wrong-constant"] as const;
export type MutationOperator = typeof MUTATION_OPERATORS[number];

export interface QuestionCode {
  path: string;
  /** Line number in the file of the first line of `text`. */
  startLine: number;
  language: string | null;
  /** The lines shown with the question. For a bug hunt this is the mutated snippet, not the real file. Elsewhere `______` may stand for what is asked about. */
  text: string;
}

/** Whether the sentence that words were taken from began before them, or goes on after them. */
export interface CutEnds {
  isCutBefore?: true;
  isCutAfter?: true;
}

/** Words from the record of a repository that settle a question. */
export interface QuestionQuote extends CutEnds {
  /** At most 400 characters. */
  text: string;
  /** Title of the commit, issue, pull request, release or document they come from. */
  title: string;
  /** Where to read it in full; null when it exists only on this device. */
  url: string | null;
  /** ISO-8601. */
  date: string | null;
}

/**
 * A question whose answer lines of code settle. In a bug hunt the learner picks a
 * line: there is one choice for each line that could be the wrong one, its id is
 * `L` and the line's number in the file (`L142`), and `question.correctAnswer` is
 * the id of the changed line. No other kind of question uses such ids.
 */
export interface CodebaseQuestion {
  /** Stable for the same index, seed and subject. */
  id: string;
  kind: QuestionKind;
  difficulty: QuestionDifficulty;
  /** Renderable by the shared question components; the answer key and explanation live here. */
  question: CodebaseQuestionPayload;
  /** The lines that prove the answer, at the indexed commit. Empty only for a `why` question about something other than code. */
  citations: Citation[];
  /** The written words that prove the answer to a `why` question, copied exactly. A stranger wrote them. */
  quotes?: QuestionQuote[];
  /** The tour stop this question belongs to, when one covers its file. */
  stopId: string | null;
  /** Only in a bank about a change: the step it is about (`ChangeStep.id`), unless it is about all of them. */
  stepId?: string;
  /** Module path (`ModuleInfo.path`). */
  module: string;
  /** Code to show with the prompt. */
  code?: QuestionCode;
  /** Bug hunts only: the seeded change. `original` is the answer key, so do not show this before the learner answers. */
  mutation?: { operator: MutationOperator; line: number; original: string; mutated: string };
}

export interface QuestionBank {
  schemaVersion: typeof CODEBASE_SCHEMA_VERSION;
  repo: IndexReference;
  seed: string;
  questions: CodebaseQuestion[];
}

export interface SymbolRef {
  path: string;
  name: string;
  kind: SymbolKind;
  parent?: string;
}

/**
 * Structural differences between two indexes of the same repository. When one of
 * them ran out of room, only what is certain is listed: a file the other index
 * may merely have left out is neither added nor removed.
 */
export interface IndexDiff {
  /** Older and newer commit. */
  from: string;
  to: string;
  files: {
    added: string[];
    removed: string[];
    /** Same path, different content. */
    modified: string[];
    /** Same or closely similar content under a new path. */
    moved: Array<{ from: string; to: string }>;
  };
  symbols: {
    added: SymbolRef[];
    removed: SymbolRef[];
    /** Same name and kind, now defined in a different file. What came along with a moved file is not repeated here. */
    moved: Array<{ name: string; kind: SymbolKind; from: string; to: string }>;
    /** Same symbol, different declaration head. */
    signatureChanged: Array<SymbolRef & { before: string; after: string }>;
  };
  edges: {
    added: Array<{ from: string; to: string }>;
    removed: Array<{ from: string; to: string }>;
  };
  /** Names of ways in (`EntryPoint.name`). */
  entryPoints: { added: string[]; removed: string[] };
  /** External packages that appeared or disappeared. */
  dependencies: { added: string[]; removed: string[] };
  /** Paths of modules of the newer index that hold a changed file or lost one. */
  modules: string[];
}

export const CHANGE_STEP_KINDS = ["entry-point", "signature", "added", "removed", "moved", "modified", "dependency"] as const;
export type ChangeStepKind = typeof CHANGE_STEP_KINDS[number];

export interface ChangeStep {
  id: string;
  kind: ChangeStepKind;
  title: string;
  /** What changed. Markdown with code spans only. */
  what: string;
  /** Why it matters, derived from the graph of the newer commit. Markdown with code spans only. */
  why: string;
  path: string;
  /** Module path (`ModuleInfo.path`). */
  module: string;
  /** Names of the symbols this step is about. */
  symbols: string[];
  /** The lines to look at in the older commit, when there are any and their text was at hand. */
  before: Citation | null;
  /** The lines to look at in the newer commit; null when the change only removed something. */
  after: Citation | null;
  /**
   * The cited lines of `before` and `after`, at most 40 each. In a longer
   * declaration both sides are cut to the same stretch, around the lines that differ.
   */
  excerpts: { before?: string; after?: string };
}

/** An ordered "what changed and why it matters" outline, for update pages and explainer videos. */
export interface ChangeWalkthrough {
  schemaVersion: typeof CODEBASE_SCHEMA_VERSION;
  repo: { owner: string | null; name: string };
  /** Older commit; null for the walkthrough of a repository's first commit. */
  from: string | null;
  to: string;
  title: string;
  summary: string;
  /** Most consequential first. */
  steps: ChangeStep[];
  affected: {
    modules: string[];
    /** Ids of tour stops whose cited lines changed or no longer exist. */
    stops: string[];
    /** Ids of questions whose cited lines changed or no longer exist. */
    questions: string[];
  };
}

export interface SearchResult {
  path: string;
  startLine: number;
  endLine: number;
  /** The symbol the hit sits in, when there is one. */
  symbol?: string;
  score: number;
  /** One line that shows why this matched. */
  preview: string;
}
