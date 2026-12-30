/**
 * Runtime checks for documents that arrive from the network, IndexedDB or a
 * file. Shapes are closed (an unknown key fails), text is bounded and free of
 * control characters (code is kept as it is written), and every reference
 * inside a document must resolve.
 */
import { compareText, shortHash } from "./hash.js";
import { isNamedByForge } from "./ref.js";
import { isSafeRepoPath } from "./source.js";
import {
  ANALYSED_CATEGORIES, CHANGE_STEP_KINDS, CODEBASE_SCHEMA_VERSION, ENTRY_POINT_KINDS, FORGE_KINDS, MANIFEST_KINDS, MODULE_KINDS, MUTATION_OPERATORS,
  QUESTION_DIFFICULTIES, QUESTION_KINDS, SKIP_REASONS, SYMBOL_KINDS, TOUR_STOP_KINDS,
  type ChangeWalkthrough, type Citation, type CodebaseIndex, type CodebaseQuestion, type CodebaseTour, type QuestionBank,
} from "./types.js";

export type Check = (value: unknown) => boolean;

const MAX_FILES = 20_000;
/** Lines of cited code a document may carry with a stop, step or question. */
export const MAX_EXCERPT_LINES = 40;
/** Characters of the same. Code with lines too long for it is data, not something to read. */
export const MAX_EXCERPT_TEXT = 20_000;

export const text = (max: number): Check => (value) => typeof value === "string" && value.length > 0 && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value);
export const prose = (max: number): Check => (value) => typeof value === "string" && value.length <= max && !/[\u0000-\u0008\u000b-\u001f\u007f]/.test(value);
/** Prose that says something. */
export const words = (max: number): Check => (value) => prose(max)(value) && (value as string).trim() !== "";
/** Lines of code as written, which may hold form feeds and the like. */
export const verbatim = (max: number): Check => (value) => typeof value === "string" && value.length <= max;
export const integer = (min = 0, max = Number.MAX_SAFE_INTEGER): Check => (value) => Number.isSafeInteger(value) && (value as number) >= min && (value as number) <= max;
export const oneOf = (values: readonly unknown[]): Check => (value) => values.includes(value);
export const nullable = (check: Check): Check => (value) => value === null || check(value);
export function list(check: Check, max: number, min = 0): Check {
  return (value) => {
    if (!Array.isArray(value) || value.length < min || value.length > max) return false;
    // An indexed loop, because `every` skips the holes a structured clone can carry.
    for (let index = 0; index < value.length; index += 1) if (!check(value[index])) return false;
    return true;
  };
}
export function shape(required: Record<string, Check>, optional: Record<string, Check> = {}): Check {
  const wanted = Object.keys(required);
  return (value) => {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
    const record = value as Record<string, unknown>;
    return wanted.every((key) => Object.hasOwn(record, key))
      && Object.keys(record).every((key) => {
        const check = Object.hasOwn(required, key) ? required[key] : Object.hasOwn(optional, key) ? optional[key] : undefined;
        return check !== undefined && check(record[key]);
      });
  };
}

export const isCommitId: Check = (value) => typeof value === "string" && /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(value);
export const isTimestamp: Check = (value) => typeof value === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value) && !Number.isNaN(Date.parse(value));
/** An address that is safe to put behind a link. */
export const isWebAddress: Check = (value) => typeof value === "string" && value.length <= 2000 && /^https:\/\/[^\s"'<>\\]+$/.test(value) && URL.canParse(value) && !new URL(value).username;
const isHash: Check = (value) => typeof value === "string" && /^[0-9a-f]{16}$/.test(value);
const isTrue: Check = (value) => value === true;
const isPath: Check = isSafeRepoPath;
export const isDirectory: Check = (value) => value === "." || isSafeRepoPath(value);
const isSubpath: Check = (value) => value === "" || isSafeRepoPath(value);
const isLanguage: Check = (value) => typeof value === "string" && /^[a-z][a-z0-9-]{0,31}$/.test(value);
export const isId: Check = (value) => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value);
const isVersion: Check = (value) => value === CODEBASE_SCHEMA_VERSION;
const name = text(200);
const line = integer(1);
export const languageShare = shape({ language: isLanguage, files: integer(), lines: integer() });

const symbol = shape(
  { name, kind: oneOf(SYMBOL_KINDS), line, endLine: line },
  { exported: isTrue, parent: name, signature: text(160), doc: text(200), uses: integer(1) },
);
const edge = shape({ to: integer(), line }, { names: list(name, 8, 1), reference: isTrue, loose: isTrue, late: isTrue });
const file = shape({
  path: isPath, category: oneOf(ANALYSED_CATEGORIES), language: nullable(isLanguage), size: integer(), lines: integer(),
  code: integer(), comments: integer(), complexity: integer(1), hash: isHash, module: integer(), rank: integer(0, 1_000_000), layer: integer(),
  symbols: list(symbol, 100_000), imports: list(edge, 100_000),
}, { summary: text(200), symbolsOmitted: integer(1), external: list(name, 10_000, 1), unresolved: list(text(400), 10_000, 1), covers: list(integer(), 1000, 1) });

const index = shape({
  schemaVersion: isVersion,
  analyser: integer(1),
  repo: shape({ kind: oneOf([...FORGE_KINDS, "local", "memory"]), owner: nullable(name), name, sha: isCommitId, subpath: isSubpath, committedAt: nullable(isTimestamp) }, { id: name, dirty: isTrue }),
  limits: shape({ maxFiles: integer(1), maxFileBytes: integer(1), maxTotalBytes: integer(1), maxIndexBytes: integer(1) }),
  stats: shape({
    listedFiles: integer(), listedBytes: integer(), analysedFiles: integer(), analysedBytes: integer(), lines: integer(),
    symbols: integer(), edges: integer(), cycles: integer(), languages: list(languageShare, 200),
  }),
  readme: nullable(shape({ path: isPath, title: text(200), summary: prose(400) })),
  license: nullable(shape({ path: isPath, spdx: nullable(text(64)) })),
  packages: list(shape({ path: isPath, kind: oneOf(MANIFEST_KINDS), name: nullable(name), description: nullable(text(400)) }), 5000),
  files: list(file, MAX_FILES),
  skipped: list(shape({ reason: oneOf(SKIP_REASONS), count: integer(1), bytes: integer(), paths: list(isPath, 40) }), SKIP_REASONS.length),
  modules: list(shape({
    path: isDirectory, name, kind: oneOf(MODULE_KINDS), purpose: text(300), purposeSource: oneOf(["manifest", "readme", "doc-comment", "derived"]),
    files: integer(1), lines: integer(), languages: list(isLanguage, 3), dependsOn: list(shape({ to: integer(), edges: integer(1) }), MAX_FILES), layer: integer(), keyFiles: list(integer(), 5),
  }), MAX_FILES),
  entryPoints: list(shape({ file: integer(), kind: oneOf(ENTRY_POINT_KINDS), name, reason: text(400) }, { line }), 5000),
  hotPaths: list(shape({ entry: integer(), files: list(integer(), 64, 2) }), 100),
  cycles: list(list(integer(), MAX_FILES, 2), 20),
  dependencies: list(shape({ name, files: integer(1) }), 60),
});

function ascending<T>(items: readonly T[], key: (item: T) => string): boolean {
  return items.every((item, at) => at === 0 || compareText(key(items[at - 1]!), key(item)) < 0);
}

export function unique(items: readonly unknown[]): boolean {
  return new Set(items).size === items.length;
}

/** Whether a value is a well-formed index whose internal references all resolve. */
export function validateCodebaseIndex(value: unknown): value is CodebaseIndex {
  if (!index(value)) return false;
  const { files, modules, entryPoints, hotPaths, cycles, skipped, repo } = value as CodebaseIndex;
  const isFile = (at: number) => at < files.length;
  if (!isNamedByForge(repo)) return false;
  if (!ascending(files, (entry) => entry.path) || !unique(modules.map((module) => module.path)) || !unique(skipped.map((group) => group.reason))) return false;
  return files.every((entry, at) => entry.module < modules.length && entry.code + entry.comments <= entry.lines
      && entry.symbols.every((item) => item.line <= item.endLine && item.endLine <= entry.lines)
      && entry.imports.every((item) => isFile(item.to) && item.to !== at && item.line <= entry.lines)
      && (entry.covers ?? []).every(isFile))
    && modules.every((module, at) => module.keyFiles.every((key) => isFile(key) && files[key]!.module === at)
      && module.dependsOn.every((dependency) => dependency.to < modules.length && dependency.to !== at))
    && entryPoints.every((entry) => isFile(entry.file) && (entry.line ?? 1) <= Math.max(1, files[entry.file]!.lines))
    && hotPaths.every((path) => path.entry < entryPoints.length && path.files.every(isFile) && path.files[0] === entryPoints[path.entry]!.file
      && path.files.every((at, step) => step === 0 || files[path.files[step - 1]!]!.imports.some((item) => item.to === at)))
    && cycles.every((cycle) => cycle.every((at, step) => isFile(at) && (step === 0 || cycle[step - 1]! < at)))
    && skipped.every((group) => group.count >= group.paths.length);
}

export const reference = shape({ owner: nullable(name), name, sha: isCommitId });
/** Where a quote was cut is only ever said when it was. */
export const cutEnds: Record<string, Check> = { isCutBefore: oneOf([true]), isCutAfter: oneOf([true]) };
/** Words someone wrote, and where. */
export const quote = shape({ text: words(400), title: text(300), url: nullable(isWebAddress), date: nullable(isTimestamp) }, cutEnds);

export const citation = shape({ path: isPath, startLine: line, endLine: line, sha: isCommitId, excerptHash: isHash });

/** The excerpt shown with a citation must be the cited lines, or the first of them when there are too many to show. */
export function excerptFits(cited: { startLine: number; endLine: number; excerptHash: string }, excerpt: string): boolean {
  if (cited.endLine < cited.startLine) return false;
  const lines = excerpt.split("\n").length;
  const span = cited.endLine - cited.startLine + 1;
  return lines <= MAX_EXCERPT_LINES && (span <= MAX_EXCERPT_LINES ? lines === span && shortHash(excerpt) === cited.excerptHash : lines <= span);
}

const tour = shape({
  schemaVersion: isVersion,
  repo: reference,
  stops: list(shape({
    id: isId, kind: oneOf(TOUR_STOP_KINDS), title: text(200), path: isPath, startLine: line, endLine: line, symbols: list(name, 40), why: prose(2000),
    module: isDirectory, prerequisites: list(isId, 64), next: list(shape({ to: isId, via: text(300) }, { line }), 64), citation, excerpt: verbatim(MAX_EXCERPT_TEXT),
  }), 64),
});

/** Whether a value is a well-formed tour. `checkCitation` compares its stops with an index. */
export function validateCodebaseTour(value: unknown): value is CodebaseTour {
  if (!tour(value)) return false;
  const { stops, repo } = value as CodebaseTour;
  const order = new Map(stops.map((stop, at) => [stop.id, at]));
  return order.size === stops.length && stops.every((stop, at) => excerptFits(stop.citation, stop.excerpt)
    && stop.citation.path === stop.path && stop.citation.sha === repo.sha && stop.citation.startLine === stop.startLine && stop.citation.endLine === stop.endLine
    && stop.prerequisites.every((id) => (order.get(id) ?? at) < at)
    && stop.next.every((next) => order.has(next.to) && next.to !== stop.id));
}

const QUESTION_LEVELS = ["recall", "comprehension", "application", "analysis", "transfer"];
const option = shape({ id: isId, label: text(512) });
const payload = shape(
  { id: isId, prompt: prose(4096), kind: oneOf(["multiple_choice", "multi_select", "ordering", "matching"]), level: oneOf(QUESTION_LEVELS), explanation: prose(8192) },
  {
    choices: list(option, 32, 2), items: list(text(512), 32, 2), correctAnswer: text(4096), correctAnswers: list(text(512), 32, 1), correctMatches: list(isId, 32, 2),
    uniqueMatches: (value) => typeof value === "boolean", hint: prose(2000), itemLabel: text(80), choiceLabel: text(80),
  },
);
const bank = shape({
  schemaVersion: isVersion,
  repo: reference,
  seed: text(200),
  questions: list(shape({
    id: isId, kind: oneOf(QUESTION_KINDS), difficulty: oneOf(QUESTION_DIFFICULTIES), question: payload, citations: list(citation, 12), stopId: nullable(isId), module: isDirectory,
  }, {
    stepId: isId,
    quotes: list(quote, 4, 1),
    code: shape({ path: isPath, startLine: line, language: nullable(isLanguage), text: verbatim(MAX_EXCERPT_TEXT) }),
    mutation: shape({ operator: oneOf(MUTATION_OPERATORS), line, original: verbatim(2000), mutated: verbatim(2000) }),
  }), 5000),
});

/** The answer key must name real options, and grade as the shared question components grade it. */
function keyResolves(question: CodebaseQuestion["question"]): boolean {
  const choices = (question.choices ?? []).map((choice) => choice.id);
  const items = question.items ?? [];
  if (!question.prompt || !unique(choices) || !unique(items)) return false;
  switch (question.kind) {
    case "multiple_choice": return choices.includes(question.correctAnswer ?? "");
    case "multi_select": return question.correctAnswers !== undefined && unique(question.correctAnswers) && question.correctAnswers.every((id) => choices.includes(id));
    case "ordering": return question.correctAnswers?.length === items.length && unique(question.correctAnswers)
      && question.correctAnswers.every((item) => items.includes(item) && !item.includes(","));
    case "matching": return question.correctMatches?.length === items.length && question.correctMatches.every((id) => choices.includes(id))
      && question.correctAnswer === items.map((item, at) => `${item}:${question.correctMatches![at]}`).join("; ");
  }
}

function mutationResolves({ code, mutation, question, citations }: CodebaseQuestion): boolean {
  if (!mutation) return true;
  if (!code || mutation.original === mutation.mutated) return false;
  const lines = code.text.split("\n");
  const at = mutation.line - code.startLine;
  if (lines[at] !== mutation.mutated || question.correctAnswer !== `L${mutation.line}`) return false;
  // Undoing the change must give back exactly the cited lines.
  const original = lines.map((text, position) => position === at ? mutation.original : text).join("\n");
  return citations.some((cited) => cited.path === code.path && cited.startLine === code.startLine && cited.excerptHash === shortHash(original));
}

/** Whether a value is a well-formed question bank whose answer keys resolve. */
export function validateQuestionBank(value: unknown): value is QuestionBank {
  if (!bank(value)) return false;
  const { questions } = value as QuestionBank;
  return unique(questions.map((entry) => entry.id))
    && questions.every((entry) => entry.id === entry.question.id && keyResolves(entry.question) && mutationResolves(entry)
      && (entry.kind === "bug-hunt") === (entry.mutation !== undefined) && (entry.kind === "why") === (entry.quotes !== undefined)
      && (entry.kind === "why" || entry.citations.length > 0) && entry.citations.every((cited) => cited.startLine <= cited.endLine));
}

const excerpt = verbatim(MAX_EXCERPT_TEXT);
const walkthrough = shape({
  schemaVersion: isVersion,
  repo: shape({ owner: nullable(name), name }),
  from: nullable(isCommitId), to: isCommitId, title: text(300), summary: prose(4000),
  steps: list(shape({
    id: isId, kind: oneOf(CHANGE_STEP_KINDS), title: text(1000), what: prose(4000), why: prose(4000), path: isPath, module: isDirectory, symbols: list(name, 40),
    before: nullable(citation), after: nullable(citation), excerpts: shape({}, { before: excerpt, after: excerpt }),
  }), 64),
  affected: shape({ modules: list(isDirectory, MAX_FILES), stops: list(isId, 64), questions: list(isId, 5000) }),
});

/** Whether a value is a well-formed walkthrough of a change. `checkCitation` compares its steps with the two indexes. */
export function validateChangeWalkthrough(value: unknown): value is ChangeWalkthrough {
  if (!walkthrough(value)) return false;
  const { steps, from, to } = value as ChangeWalkthrough;
  // Where lines are cited they are shown, and a step has at least one side to look at.
  const fits = (cited: Citation | null, shown: string | undefined, sha: string | null) => cited === null ? shown === undefined : shown !== undefined && cited.sha === sha && excerptFits(cited, shown);
  return unique(steps.map((step) => step.id)) && steps.every(({ before, after, excerpts }) => (before !== null || after !== null) && fits(before, excerpts.before, from) && fits(after, excerpts.after, to));
}
