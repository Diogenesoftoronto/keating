import { checkedMathQuestion } from "./math-question.js";
import { readSourceCitations } from "./source-citation.js";
import {
  UI_CONTRACT_VERSION,
  MIN_EXAM_QUESTIONS,
  validateUiDocument,
  type UiDeckCard,
  type UiDocument,
  type UiDocumentNode,
  type UiDocumentRetention,
  type UiOption,
  type UiQuestion,
  type UiQuestionLevel,
  type UiQuestionType,
  type UiStudyPlanItem,
  type UiStudyPlanLink,
  type UiTaskItem,
  type UiTaskKind,
  type UiTaskNode,
  type UiSimulationParameter,
  type UiSimulationReadout,
  type UiTaskSubmission,
  type UiCodingChallengeNode,
  type UiLabNode,
  type UiLanguageRound,
} from "./ui.js";
import { WEB_OPENUI_COMPONENTS } from "./rendering.js";
import { isValidSimulationExpression } from "./simulation-expression.js";
import { MANIPULATIVE_TITLES, manipulativeModelFromProps } from "./manipulatives.js";
import { INTERACTIVE_TITLES, interactiveKindForComponent, isInteractiveConfig } from "./interactive-replies.js";
import type { SystemDesignSpec } from "./system-design.js";
import { SYSTEM_DESIGN_KINDS } from "./system-design.js";

export interface CompileSharedOpenUIOptions {
  documentId: string;
  revision?: number;
  createdAt?: string;
  updatedAt?: string;
  retention?: UiDocumentRetention;
}

export type OpenUISourceFailureKind = "partial" | "invalid" | "unsafe" | "unsupported";

export type OpenUISourceCompileResult =
  | { ok: true; document: UiDocument }
  | { ok: false; kind: OpenUISourceFailureKind; message: string; source: string };

export const SHARED_OPENUI_COMPONENT_MAPPERS = [
  "LearningSurface", "Explanation", "Callout", "Question", "Quiz", "Exam", "Flashcards",
  "StudyPlan", "ConceptMap", "LearningImage", "SharedNotes",
  "Assignment", "Practice", "Draft", "Fieldwork", "Connect", "PersonBrief", "AudioResponse", "VideoResponse", "Simulation", "Diagram", "SystemDesign", "CodingChallenge", "MusicLab", "LanguagePractice", "Lab",
  "NumberLine", "TenFrame", "PlaceValue", "FractionBars", "CountingArray", "Clock",
  "StateMachine", "Construction", "FractionLine", "EquationWorkbench", "PermutationLab",
  "LinkedModel", "SortBoard", "DataExplorer", "PlanTimeline", "EvidenceBoard",
  "Anatomy3D", "PharmLab", "MethodsLab", "PhysicsLab",
] as const satisfies typeof WEB_OPENUI_COMPONENTS;

// Persisted sessions may still contain the retired streamed animation component.
// Keep it parser-only so old content degrades to a trusted-surface handoff without
// advertising it to current generators through WEB_OPENUI_COMPONENTS.
const LEGACY_COMPILE_ONLY_COMPONENTS = ["LearningAnimation"] as const;
const COMPONENTS = new Set<string>([
  ...SHARED_OPENUI_COMPONENT_MAPPERS,
  ...LEGACY_COMPILE_ONLY_COMPONENTS,
]);
const MAX_SOURCE_LENGTH = 131_072;
const MAX_STATEMENTS = 64;
const MAX_COLLECTION_LENGTH = 512;
const MAX_DEPTH = 24;
const FORBIDDEN_IDENTIFIERS = new Set([
  "eval", "Function", "globalThis", "window", "document", "process", "require",
  "import", "export", "fetch", "XMLHttpRequest", "WebSocket", "constructor", "prototype", "__proto__",
]);

interface ReferenceValue { kind: "reference"; name: string }
type SourceValue = string | number | boolean | null | ReferenceValue | SourceValue[] | { [key: string]: SourceValue };
interface SourceElement { kind: "element"; typeName: string; statementId: string; props: Record<string, unknown> }
interface ParsedStatement { id: string; component: string; args: SourceValue[] }

class OpenUISourceError extends Error {
  constructor(readonly kind: OpenUISourceFailureKind, message: string) {
    super(message);
    this.name = "OpenUISourceError";
  }
}

class SourceParser {
  private index = 0;

  constructor(private readonly source: string) {}

  parse(): ParsedStatement[] {
    const statements: ParsedStatement[] = [];
    this.skipSpace();
    while (!this.done()) {
      if (statements.length >= MAX_STATEMENTS) this.fail("invalid", "OpenUI source contains too many statements.");
      statements.push(this.statement());
      const space = this.skipSpace();
      if (!this.done() && space === 0) this.fail("invalid", "OpenUI statements must be separated by whitespace.");
    }
    return statements;
  }

  private statement(): ParsedStatement {
    const id = this.identifier("binding name");
    this.rejectIdentifier(id);
    this.skipSpace();
    this.expect("=", "assignment");
    this.skipSpace();
    const component = this.identifier("component name");
    this.rejectIdentifier(component);
    if (!COMPONENTS.has(component)) this.fail("unsupported", `OpenUI component ${component} is not supported by this contract version.`);
    this.skipSpace();
    this.expect("(", "component arguments");
    const args: SourceValue[] = [];
    this.skipSpace();
    if (this.peek() !== ")") {
      while (true) {
        if (args.length >= 16) this.fail("invalid", "OpenUI component contains too many arguments.");
        args.push(this.value(0));
        this.skipSpace();
        if (this.peek() !== ",") break;
        this.index += 1;
        this.skipSpace();
        if (this.peek() === ")") this.fail("invalid", "Trailing commas are not accepted in OpenUI component arguments.");
      }
    }
    this.expect(")", "component arguments");
    return { id, component, args };
  }

  private value(depth: number): SourceValue {
    if (depth > MAX_DEPTH) this.fail("invalid", "OpenUI source is nested too deeply.");
    this.skipSpace();
    const next = this.peek();
    if (next === undefined) this.fail("partial", "OpenUI source ends inside a value.");
    if (next === '"') return this.string();
    if (next === "[") return this.array(depth + 1);
    if (next === "{") return this.object(depth + 1);
    if (next === "-" || /[0-9]/.test(next)) return this.number();
    if (/[A-Za-z_$]/.test(next)) {
      const identifier = this.identifier("value");
      if (identifier === "true") return true;
      if (identifier === "false") return false;
      if (identifier === "null") return null;
      this.rejectIdentifier(identifier);
      return { kind: "reference", name: identifier };
    }
    if (next === "@") this.fail("unsafe", "OpenUI directives are not allowed.");
    this.fail("invalid", `Unexpected token ${JSON.stringify(next)} in OpenUI source.`);
  }

  private array(depth: number): SourceValue[] {
    this.index += 1;
    const result: SourceValue[] = [];
    this.skipSpace();
    if (this.peek() === "]") {
      this.index += 1;
      return result;
    }
    while (true) {
      if (result.length >= MAX_COLLECTION_LENGTH) this.fail("invalid", "OpenUI array is too large.");
      result.push(this.value(depth));
      this.skipSpace();
      const next = this.peek();
      if (next === "]") {
        this.index += 1;
        return result;
      }
      this.expect(",", "array");
      this.skipSpace();
      if (this.peek() === "]") this.fail("invalid", "Trailing commas are not accepted in OpenUI arrays.");
    }
  }

  private object(depth: number): { [key: string]: SourceValue } {
    this.index += 1;
    const result: { [key: string]: SourceValue } = Object.create(null) as { [key: string]: SourceValue };
    let count = 0;
    this.skipSpace();
    if (this.peek() === "}") {
      this.index += 1;
      return result;
    }
    while (true) {
      if (count >= MAX_COLLECTION_LENGTH) this.fail("invalid", "OpenUI object has too many fields.");
      const key = this.peek() === '"' ? this.string() : this.identifier("object key");
      if (FORBIDDEN_IDENTIFIERS.has(key) || Object.prototype.hasOwnProperty.call(result, key)) {
        this.fail(FORBIDDEN_IDENTIFIERS.has(key) ? "unsafe" : "invalid", `OpenUI object field ${key} is not allowed.`);
      }
      this.skipSpace();
      this.expect(":", "object field");
      result[key] = this.value(depth);
      count += 1;
      this.skipSpace();
      const next = this.peek();
      if (next === "}") {
        this.index += 1;
        return result;
      }
      this.expect(",", "object");
      this.skipSpace();
      if (this.peek() === "}") this.fail("invalid", "Trailing commas are not accepted in OpenUI objects.");
    }
  }

  private string(): string {
    const start = this.index;
    this.index += 1;
    let escaped = false;
    while (!this.done()) {
      const character = this.source[this.index++]!;
      if (escaped) {
        escaped = false;
        continue;
      }
      if (character === "\\") {
        escaped = true;
        continue;
      }
      if (character === '"') {
        try {
          return JSON.parse(this.source.slice(start, this.index)) as string;
        } catch {
          this.fail("invalid", "OpenUI string contains an invalid escape sequence.");
        }
      }
      if (character === "\n" || character === "\r" || character.charCodeAt(0) < 0x20) {
        this.fail("invalid", "OpenUI strings must use escaped control characters.");
      }
    }
    this.fail("partial", "OpenUI source ends inside a string.");
  }

  private number(): number {
    const match = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(this.source.slice(this.index));
    if (!match) this.fail("invalid", "OpenUI number is invalid.");
    this.index += match[0].length;
    const result = Number(match[0]);
    if (!Number.isFinite(result)) this.fail("invalid", "OpenUI number must be finite.");
    return result;
  }

  private identifier(context: string): string {
    const match = /^[A-Za-z_$][A-Za-z0-9_$-]*/.exec(this.source.slice(this.index));
    if (!match) {
      if (this.done()) this.fail("partial", `OpenUI source ends before the ${context}.`);
      this.fail("invalid", `OpenUI ${context} is invalid.`);
    }
    this.index += match[0].length;
    return match[0];
  }

  private rejectIdentifier(identifier: string): void {
    if (FORBIDDEN_IDENTIFIERS.has(identifier)) this.fail("unsafe", `OpenUI identifier ${identifier} is not allowed.`);
  }

  private expect(expected: string, context: string): void {
    if (this.peek() === expected) {
      this.index += 1;
      return;
    }
    if (this.done()) this.fail("partial", `OpenUI source ends inside ${context}.`);
    this.fail("invalid", `OpenUI ${context} is malformed.`);
  }

  private skipSpace(): number {
    const start = this.index;
    while (!this.done() && /\s/.test(this.source[this.index]!)) this.index += 1;
    return this.index - start;
  }

  private peek(): string | undefined { return this.source[this.index]; }
  private done(): boolean { return this.index >= this.source.length; }
  private fail(kind: OpenUISourceFailureKind, message: string): never { throw new OpenUISourceError(kind, message); }
}

/** Interactive replies take `Name(title, config, brief?)`; the object form adds an optional `id`. */
const INTERACTIVE_POSITIONAL = ["title", "config", "brief"] as const;

const POSITIONAL_FIELDS: Readonly<Record<string, readonly string[]>> = {
  LearningSurface: ["content", "title", "description", "lifecycle"],
  Explanation: ["markdown", "title"],
  Callout: ["markdown", "tone", "title"],
  Question: ["questions", "lifecycle", "topic", "intro"],
  Quiz: ["id", "topic", "questions", "lifecycle", "timeLimit"],
  Exam: ["id", "topic", "questions", "lifecycle", "examTimeLimit"],
  LanguagePractice: ["id", "title", "language", "rounds", "lifecycle"],
  Flashcards: ["id", "topic", "title", "cards", "lifecycle", "description"],
  StudyPlan: ["id", "title", "items", "lifecycle", "overview", "relatedPlans"],
  ConceptMap: ["code", "lifecycle", "title"],
  SystemDesign: ["id", "title", "brief", "components", "connections", "checks", "criteria", "lifecycle", "kinds"],
  Diagram: ["id", "title", "brief", "components", "connections", "checks", "criteria", "lifecycle", "kinds"],
  LearningImage: ["src", "alt", "lifecycle", "title", "caption"],
  LearningAnimation: ["topic", "html", "lifecycle", "summary"],
  SharedNotes: ["id", "title", "lifecycle", "initialValue", "placeholder"],
  AudioResponse: ["id", "title", "brief", "criteria", "timeLimitSeconds", "lifecycle"],
  VideoResponse: ["id", "title", "brief", "criteria", "timeLimitSeconds", "lifecycle"],
  Assignment: ["id", "title", "brief", "criteria", "lifecycle", "estimatedMinutes", "steps", "dueAt", "availableFrom"],
  Practice: ["id", "title", "brief", "exercises", "lifecycle", "estimatedMinutes", "dueAt", "availableFrom"],
  Draft: ["id", "title", "prompt", "rubric", "lifecycle", "targetWords", "round", "dueAt", "availableFrom"],
  Fieldwork: ["id", "title", "objective", "protocol", "lifecycle", "estimatedMinutes", "dueAt", "availableFrom"],
  Connect: ["id", "title", "idea", "actions", "lifecycle", "estimatedMinutes", "dueAt", "availableFrom"],
  PersonBrief: ["id", "name", "profile", "questions", "sources", "lifecycle", "meetingAt"],
  Simulation: ["id", "title", "parameters", "readouts", "lifecycle", "brief"],
  CodingChallenge: ["id", "title", "prompt", "language", "starterCode", "entrypoint", "tests", "lifecycle", "hint"],
  Lab: ["id", "title", "brief", "adapter", "checkpoints", "lifecycle"],
  MusicLab: ["id", "title", "code", "lifecycle", "brief", "controls", "visualization"],
  NumberLine: ["id", "title", "min", "max", "step", "marks", "jumps", "prompt", "lifecycle", "brief", "labelEvery"],
  TenFrame: ["id", "title", "filled", "frames", "prompt", "lifecycle", "brief"],
  PlaceValue: ["id", "title", "value", "prompt", "lifecycle", "brief"],
  FractionBars: ["id", "title", "bars", "prompt", "lifecycle", "brief"],
  CountingArray: ["id", "title", "rows", "columns", "symbol", "prompt", "lifecycle", "brief"],
  Clock: ["id", "title", "hour", "minute", "prompt", "lifecycle", "brief"],
  StateMachine: INTERACTIVE_POSITIONAL,
  Construction: INTERACTIVE_POSITIONAL,
  FractionLine: INTERACTIVE_POSITIONAL,
  EquationWorkbench: INTERACTIVE_POSITIONAL,
  PermutationLab: INTERACTIVE_POSITIONAL,
  LinkedModel: INTERACTIVE_POSITIONAL,
  SortBoard: INTERACTIVE_POSITIONAL,
  DataExplorer: INTERACTIVE_POSITIONAL,
  PlanTimeline: INTERACTIVE_POSITIONAL,
  EvidenceBoard: INTERACTIVE_POSITIONAL,
  Anatomy3D: INTERACTIVE_POSITIONAL,
  PharmLab: INTERACTIVE_POSITIONAL,
  MethodsLab: INTERACTIVE_POSITIONAL,
  PhysicsLab: INTERACTIVE_POSITIONAL,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function isReference(value: unknown): value is ReferenceValue {
  return isRecord(value) && value.kind === "reference" && typeof value.name === "string";
}

function propsFor(statement: ParsedStatement): Record<string, SourceValue> {
  if (statement.args.length === 1 && isRecord(statement.args[0]) && !isReference(statement.args[0])) {
    return statement.args[0] as Record<string, SourceValue>;
  }
  const fields = POSITIONAL_FIELDS[statement.component];
  if (!fields || statement.args.length > fields.length) throw new OpenUISourceError("invalid", `${statement.component} has too many arguments.`);
  return Object.fromEntries(statement.args.map((value, index) => [fields[index]!, value]));
}

function buildElements(statements: ParsedStatement[]): SourceElement {
  const definitions = new Map<string, ParsedStatement>();
  for (const statement of statements) {
    if (definitions.has(statement.id)) throw new OpenUISourceError("invalid", `OpenUI binding ${statement.id} is duplicated.`);
    definitions.set(statement.id, statement);
  }
  const cache = new Map<string, SourceElement>();
  const active = new Set<string>();
  const resolveValue = (value: SourceValue): unknown => {
    if (Array.isArray(value)) return value.map(resolveValue);
    if (isRecord(value)) {
      if (isReference(value)) return resolveElement(value.name);
      return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, resolveValue(child as SourceValue)]));
    }
    return value;
  };
  const resolveElement = (id: string): SourceElement => {
    const cached = cache.get(id);
    if (cached) return cached;
    const statement = definitions.get(id);
    if (!statement) throw new OpenUISourceError("invalid", `OpenUI binding ${id} is unresolved.`);
    if (active.has(id)) throw new OpenUISourceError("invalid", `OpenUI binding ${id} is recursive.`);
    active.add(id);
    const element: SourceElement = {
      kind: "element",
      typeName: statement.component,
      statementId: statement.id,
      props: Object.fromEntries(Object.entries(propsFor(statement)).map(([key, value]) => [key, resolveValue(value)])),
    };
    active.delete(id);
    cache.set(id, element);
    return element;
  };
  const root = resolveElement("root");
  if (root.typeName !== "LearningSurface") throw new OpenUISourceError("invalid", "OpenUI source has no LearningSurface root.");
  return root;
}

function record(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

function text(value: unknown, fallback = ""): string { return typeof value === "string" ? value : fallback; }
function optionalText(value: unknown): string | undefined { return typeof value === "string" ? value : undefined; }
function textArray(value: unknown): string[] | undefined { return Array.isArray(value) && value.every((entry) => typeof entry === "string") ? value : undefined; }
function numberValue(value: unknown): number | undefined { return typeof value === "number" && Number.isFinite(value) ? value : undefined; }
function booleanValue(value: unknown): boolean | undefined { return typeof value === "boolean" ? value : undefined; }
function retentionValue(value: unknown): UiDocumentRetention | undefined { return value === "ephemeral" || value === "resumable" || value === "workspace" ? value : undefined; }

function numberOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function simulationParameter(entry: unknown, index: number, parentId: string): UiSimulationParameter {
  const parameter = record(entry);
  const fallback = childId(parentId, "parameter", index);
  const min = numberOr(parameter.min, 0);
  const max = numberOr(parameter.max, min + 1);
  const span = max > min ? max : min + 1;
  const step = positiveNumber(parameter.step);
  return {
    id: contractId(text(parameter.id, fallback), fallback),
    label: text(parameter.label, `Parameter ${index + 1}`),
    ...(optionalText(parameter.unit) ? { unit: text(parameter.unit) } : {}),
    min,
    max: span,
    ...(step !== undefined && step > 0 ? { step } : {}),
    value: Math.min(Math.max(numberOr(parameter.value, min), min), span),
  };
}

function simulationReadout(entry: unknown, index: number, parentId: string): UiSimulationReadout {
  const readout = record(entry);
  const fallback = childId(parentId, "readout", index);
  const precision = positiveNumber(readout.precision);
  return {
    id: contractId(text(readout.id, fallback), fallback),
    label: text(readout.label, `Readout ${index + 1}`),
    ...(optionalText(readout.unit) ? { unit: text(readout.unit) } : {}),
    expr: text(readout.expr),
    ...(precision !== undefined && Number.isInteger(precision) && precision <= 6 ? { precision } : {}),
    ...(readout.emphasis === true ? { emphasis: true } : {}),
  };
}

/** Only a well-formed instant is carried through; anything else is dropped. */
function isoTimestamp(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? undefined : at.toISOString();
}

function positiveNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/**
 * The four away-from-the-chat components share one contract node; they differ
 * in framing, in what the item list means, and in what is handed back.
 */
function taskNode(
  kind: UiTaskKind,
  id: string,
  props: Record<string, unknown>,
  brief: unknown,
  criteria: unknown,
  items: unknown,
  submission: UiTaskSubmission,
): UiTaskNode {
  const nodeId = contractId(text(props.id, id), id);
  const criteriaList = textArray(criteria);
  const round = positiveNumber(props.round);
  const estimatedMinutes = positiveNumber(props.estimatedMinutes);
  return {
    type: "task",
    kind,
    id: nodeId,
    title: text(props.title, defaultTaskTitle(kind)),
    brief: text(brief),
    ...(criteriaList?.length ? { criteria: criteriaList } : {}),
    ...(Array.isArray(items) ? { items: items.map((entry, itemIndex) => taskItem(entry, itemIndex, nodeId)) } : {}),
    ...(estimatedMinutes !== undefined ? { estimatedMinutes } : {}),
    ...(isoTimestamp(props.dueAt) ? { dueAt: isoTimestamp(props.dueAt)! } : {}),
    ...(isoTimestamp(props.availableFrom) ? { availableFrom: isoTimestamp(props.availableFrom)! } : {}),
    ...(round !== undefined ? { round } : {}),
    submission,
  };
}

function defaultTaskTitle(kind: UiTaskKind): string {
  if (kind === "practice") return "Practice set";
  if (kind === "draft") return "Draft";
  if (kind === "fieldwork") return "Fieldwork";
  if (kind === "connect") return "Share with others";
  if (kind === "person") return "Person brief";
  return "Assignment";
}

function taskItem(entry: unknown, index: number, parentId: string): UiTaskItem {
  const item = record(entry);
  const fallback = childId(parentId, "item", index);
  return {
    id: contractId(text(item.id, fallback), fallback),
    title: text(item.title, `Step ${index + 1}`),
    ...(optionalText(item.detail) ? { detail: text(item.detail) } : {}),
  };
}

function contractId(value: string, fallback: string): string {
  const normalized = value.normalize("NFKD").replace(/[^a-zA-Z0-9._:-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 128);
  return normalized || fallback;
}

function childId(parent: string, kind: string, index?: number): string {
  return contractId(`${parent}-${kind}${index === undefined ? "" : `-${index + 1}`}`, `${kind}-${(index ?? 0) + 1}`);
}

function elementId(element: SourceElement, fallback: string): string { return contractId(element.statementId || fallback, fallback); }
function choices(parent: string, value: unknown): UiOption[] | undefined { return textArray(value)?.map((label, index) => ({ id: childId(parent, "choice", index), label })); }

function normalizeChoiceAnswer(value: string, mappedChoices: readonly UiOption[] | undefined, field: string): string {
  if (!mappedChoices) return value;
  const byId = mappedChoices.find((choice) => choice.id === value);
  if (byId) return byId.id;
  const exact = mappedChoices.filter((choice) => choice.label === value);
  if (exact.length === 1) return exact[0]!.id;
  if (exact.length > 1) throw new OpenUISourceError("invalid", `${field} label ${JSON.stringify(value)} is ambiguous.`);
  const folded = mappedChoices.filter((choice) => choice.label.toLocaleLowerCase() === value.toLocaleLowerCase());
  if (folded.length === 1) return folded[0]!.id;
  if (folded.length > 1) throw new OpenUISourceError("invalid", `${field} label ${JSON.stringify(value)} is ambiguous.`);
  throw new OpenUISourceError("invalid", `${field} value ${JSON.stringify(value)} does not match a choice.`);
}

function blanks(value: unknown): UiQuestion["blanks"] {
  if (!Array.isArray(value)) return undefined;
  return value.map((entry) => {
    const item = record(entry);
    return { ...(optionalText(item.placeholder) !== undefined ? { placeholder: text(item.placeholder) } : {}), ...(optionalText(item.hint) !== undefined ? { hint: text(item.hint) } : {}) };
  });
}

/**
 * Rows that do not show their own answer. Authors tend to list steps in the right
 * order and an answer bank beside its matching rows, and every surface opens on
 * the list as given. The deal depends only on the rows, so compiling the same
 * source again opens the same way and a saved arrangement still fits.
 */
function unsolved<T>(rows: readonly T[], words: (row: T) => string, solved: (rows: readonly T[]) => boolean): T[] {
  if (rows.length < 2 || !solved(rows)) return [...rows];
  let state = 0x811c9dc5;
  for (const character of rows.map(words).join("\n")) state = Math.imul(state ^ character.codePointAt(0)!, 0x01000193);
  state ||= 1;
  const dealt = [...rows];
  for (let last = dealt.length - 1; last > 0; last -= 1) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    const pick = (state >>> 0) % (last + 1);
    [dealt[last], dealt[pick]] = [dealt[pick]!, dealt[last]!];
  }
  return solved(dealt) ? [...dealt.slice(1), dealt[0]!] : dealt;
}

/** The key in the rows' own words. A key no arrangement can reach would mark every learner wrong, so it is refused. */
function orderingKey(rows: readonly string[], key: readonly string[]): string[] {
  const folded = (value: string) => value.trim().replace(/\s+/g, " ").toLocaleLowerCase();
  const left = [...rows];
  const ordered = key.map((entry) => {
    const near = left.filter((row) => folded(row) === folded(entry));
    const match = left.includes(entry) ? entry : near.length === 1 ? near[0]! : undefined;
    if (match === undefined) throw new OpenUISourceError("invalid", `Ordering answers must name every item once: ${JSON.stringify(entry)} does not.`);
    left.splice(left.indexOf(match), 1);
    return match;
  });
  if (left.length) throw new OpenUISourceError("invalid", `Ordering answers must name every item once: ${JSON.stringify(left[0])} is missing.`);
  return ordered;
}

/** Quiz rows may arrive as `options`, the field its other formats use. */
function orderingParts(item: Record<string, unknown>): Pick<UiQuestion, "items" | "correctAnswers"> {
  const key = textArray(item.correctAnswers);
  const rows = textArray(item.items) ?? textArray(item.options) ?? textArray(item.choices) ?? key;
  if (!rows) return {};
  if (!key) return { items: rows };
  const correctAnswers = orderingKey(rows, key);
  return { items: unsolved(rows, (row) => row, (shown) => shown.every((row, index) => row === correctAnswers[index])), correctAnswers };
}

function question(parent: string, value: unknown, index: number, quiz = false): UiQuestion {
  const item = record(value);
  const fallbackId = childId(parent, "question", index);
  const id = quiz ? contractId(`${parent}-${text(item.id, `question-${index + 1}`)}`, fallbackId) : fallbackId;
  const rawKind = text(item.type, quiz ? "short_answer" : "choice") as UiQuestionType;
  const ordering = rawKind === "ordering" ? orderingParts(item) : undefined;
  const mappedChoices = ordering ? undefined : choices(id, quiz ? item.options : item.choices)
    ?? (rawKind === "true_false" ? [{ id: childId(id, "true"), label: "True" }, { id: childId(id, "false"), label: "False" }] : undefined);
  const correctMatches = textArray(item.correctMatches)?.map((answer) => normalizeChoiceAnswer(answer, mappedChoices, "correctMatches"));
  const shownChoices = mappedChoices && rawKind === "matching" && correctMatches
    ? unsolved(mappedChoices, (choice) => choice.label, (shown) => correctMatches.every((answer, row) => shown[row]?.id === answer))
    : mappedChoices;
  const rawCorrectAnswers = ordering ? undefined : textArray(item.correctAnswers);
  const rawCorrectAnswer = optionalText(item.correctAnswer);
  const math = item.mathProblem !== undefined ? checkedMathQuestion(item.mathProblem, rawCorrectAnswer ?? "") : undefined;
  const citations = readSourceCitations(item.citations);
  return {
    id,
    prompt: math?.question ?? text(item.question, "Question"),
    ...(math ? { mathProblem: math.mathProblem } : {}),
    kind: rawKind,
    ...(optionalText(item.header) !== undefined ? { header: text(item.header) } : {}),
    ...(shownChoices ? { choices: shownChoices } : {}),
    ...(ordering ?? (textArray(item.items) ? { items: textArray(item.items) } : {})),
    ...(blanks(item.blanks) ? { blanks: blanks(item.blanks) } : {}),
    ...(optionalText(item.hint) !== undefined ? { hint: text(item.hint) } : {}),
    ...(booleanValue(item.allowText) !== undefined ? { allowText: booleanValue(item.allowText) } : {}),
    ...(booleanValue(item.multiSelect) !== undefined || rawKind === "multi_select" ? { multiSelect: booleanValue(item.multiSelect) ?? true } : {}),
    ...(booleanValue(item.requireReasons) !== undefined ? { requireReasons: booleanValue(item.requireReasons) } : {}),
    ...(optionalText(item.itemLabel) !== undefined ? { itemLabel: text(item.itemLabel) } : {}),
    ...(optionalText(item.choiceLabel) !== undefined ? { choiceLabel: text(item.choiceLabel) } : {}),
    ...(optionalText(item.reasonLabel) !== undefined ? { reasonLabel: text(item.reasonLabel) } : {}),
    ...(booleanValue(item.uniqueMatches) !== undefined ? { uniqueMatches: booleanValue(item.uniqueMatches) } : {}),
    ...(correctMatches ? { correctMatches } : {}),
    ...(optionalText(item.level) !== undefined ? { level: text(item.level) as UiQuestionLevel } : {}),
    ...(rawCorrectAnswer !== undefined ? { correctAnswer: math ? rawCorrectAnswer : normalizeChoiceAnswer(rawCorrectAnswer, mappedChoices, "correctAnswer") } : {}),
    ...(rawCorrectAnswers ? { correctAnswers: rawCorrectAnswers.map((answer) => normalizeChoiceAnswer(answer, mappedChoices, "correctAnswers")) } : {}),
    ...(optionalText(item.explanation) !== undefined ? { explanation: text(item.explanation) } : {}),
    ...(optionalText(item.rubric) !== undefined ? { rubric: text(item.rubric) } : {}),
    ...(numberValue(item.timeLimit) !== undefined ? { timeLimit: numberValue(item.timeLimit) } : {}),
    ...(numberValue(item.min) !== undefined ? { min: numberValue(item.min) } : {}),
    ...(numberValue(item.max) !== undefined ? { max: numberValue(item.max) } : {}),
    ...(numberValue(item.step) !== undefined ? { step: numberValue(item.step) } : {}),
    ...(citations.length ? { citations } : {}),
  };
}

function planItem(value: unknown, index: number, parent = "plan"): UiStudyPlanItem {
  const item = record(value);
  const id = contractId(text(item.id, childId(parent, "item", index)), childId(parent, "item", index));
  const children = Array.isArray(item.children) ? item.children.map((child, childIndex) => planItem(child, childIndex, id)) : undefined;
  return {
    id,
    title: text(item.title, "Study item"),
    ...(optionalText(item.detail) !== undefined ? { detail: text(item.detail) } : {}),
    ...(textArray(item.dependsOn) ? { dependsOn: textArray(item.dependsOn)?.map((dependency) => contractId(dependency, "dependency")) } : {}),
    ...(numberValue(item.estimatedMinutes) !== undefined ? { estimatedMinutes: numberValue(item.estimatedMinutes) } : {}),
    ...(textArray(item.outcomes) ? { outcomes: textArray(item.outcomes) } : {}),
    status: "not_started",
    ...(children?.length ? { children } : {}),
  };
}

function planLink(value: unknown, index: number): UiStudyPlanLink {
  const link = record(value);
  const relation = optionalText(link.relation);
  return {
    planId: contractId(text(link.planId, `related-plan-${index + 1}`), `related-plan-${index + 1}`),
    title: text(link.title, "Related plan"),
    ...(relation === "prerequisite" || relation === "follow-up" || relation === "related" ? { relation } : {}),
    ...(optionalText(link.detail) !== undefined ? { detail: text(link.detail) } : {}),
  };
}

function mapElement(element: SourceElement, index: number): UiDocumentNode[] {
  const id = elementId(element, `openui-node-${index + 1}`);
  const props = element.props;
  switch (element.typeName) {
    case "Explanation": {
      const title = optionalText(props.title);
      return [{ type: "markdown", id, markdown: `${title ? `### ${title}\n\n` : ""}${text(props.markdown)}` }];
    }
    case "Callout": return [{ type: "callout", id, markdown: text(props.markdown), tone: text(props.tone, "info") as "info" | "hint" | "check" | "warning", ...(optionalText(props.title) ? { title: text(props.title) } : {}) }];
    case "Question": return [{ type: "question-group", id, ...(optionalText(props.topic) !== undefined ? { topic: text(props.topic) } : {}), ...(optionalText(props.intro) !== undefined ? { intro: text(props.intro) } : {}), questions: Array.isArray(props.questions) ? props.questions.map((entry, questionIndex) => question(id, entry, questionIndex)) : [] }];
    case "Quiz": return [{ type: "quiz", id: contractId(text(props.id, id), id), title: text(props.topic, "Quiz"), ...(positiveNumber(props.timeLimit) !== undefined ? { timeLimit: positiveNumber(props.timeLimit)! } : {}), questions: Array.isArray(props.questions) ? props.questions.map((entry, questionIndex) => question(id, entry, questionIndex, true)) : [] }];
    case "LanguagePractice": return [{ type: "language-practice", id: contractId(text(props.id, id), id), title: text(props.title, "Language practice"), language: text(props.language), rounds: props.rounds as UiLanguageRound[] }];
    case "Exam": {
      if (!Array.isArray(props.questions) || props.questions.length < MIN_EXAM_QUESTIONS) {
        throw new OpenUISourceError("invalid", `Exam requires at least ${MIN_EXAM_QUESTIONS} questions.`);
      }
      return [{ type: "quiz", mode: "exam", id: contractId(text(props.id, id), id), title: text(props.topic, "Exam"), examTimeLimit: props.examTimeLimit === undefined ? 1800 : props.examTimeLimit as number, questions: props.questions.map((entry, questionIndex) => question(id, entry, questionIndex, true)) }];
    }
    case "Flashcards": return [{
      type: "deck", id: contractId(text(props.id, id), id), title: text(props.title, "Flashcards"), topic: text(props.topic, "Study"),
      ...(optionalText(props.description) !== undefined ? { description: text(props.description) } : {}),
      cards: Array.isArray(props.cards) ? props.cards.map((entry, cardIndex): UiDeckCard => {
        const card = record(entry);
        return { id: contractId(text(card.id, childId(id, "card", cardIndex)), childId(id, "card", cardIndex)), front: text(card.front, "Front"), back: text(card.back, "Back"), ...(textArray(card.tags) ? { tags: textArray(card.tags) } : {}) };
      }) : [],
    }];
    case "StudyPlan": return [{
      type: "study-plan", id: contractId(text(props.id, id), id), title: text(props.title, "Study plan"),
      ...(optionalText(props.overview) ? { overview: text(props.overview) } : {}),
      items: Array.isArray(props.items) ? props.items.map((entry, itemIndex) => planItem(entry, itemIndex, id)) : [],
      ...(Array.isArray(props.relatedPlans) ? { relatedPlans: props.relatedPlans.map(planLink) } : {}),
    }];
    case "ConceptMap": return [{ type: "concept-map", id, source: text(props.code), ...(optionalText(props.title) ? { title: text(props.title) } : {}) }];
    case "Diagram":
    case "SystemDesign": return [{
      type: "task", kind: "practice", id: contractId(text(props.id, id), id),
      title: text(props.title, element.typeName === "SystemDesign" ? "System design" : "Diagram"), brief: text(props.brief),
      ...(props.criteria !== undefined ? { criteria: props.criteria as string[] } : {}),
      diagram: { components: props.components, connections: props.connections, checks: props.checks,
        ...(props.kinds !== undefined ? { kinds: props.kinds } : element.typeName === "SystemDesign" ? { kinds: [...SYSTEM_DESIGN_KINDS] } : {}),
      } as SystemDesignSpec,
      submission: { format: "text", label: "Explain your diagram and choices" },
    }];
    case "LearningImage": return [{ type: "image", id, alt: text(props.alt, "Learning image"), resource: { id: childId(id, "resource"), title: text(props.title, "Learning image"), format: "uri", uri: text(props.src) } }];
    case "LearningAnimation": return [{
      type: "handoff",
      id,
      target: "web",
      reason: text(props.summary, `Open the ${text(props.topic, "learning")} animation in Keating web`),
      context: "This persisted interaction contains executable HTML. The portable learner contract records a trusted-surface handoff without embedding or executing that HTML.",
    }];
    case "Simulation": {
      const simulationId = contractId(text(props.id, id), id);
      const parameters = Array.isArray(props.parameters) ? props.parameters.map((entry, parameterIndex) => simulationParameter(entry, parameterIndex, simulationId)) : [];
      const parameterIds = parameters.map((parameter) => parameter.id);
      return [{
        type: "simulation",
        id: simulationId,
        title: text(props.title, "Simulation"),
        ...(optionalText(props.brief) ? { brief: text(props.brief) } : {}),
        parameters,
        // A readout whose expression does not parse against the declared
        // parameters is dropped here rather than failing the whole document:
        // the rest of the lesson is still worth showing.
        readouts: Array.isArray(props.readouts)
          ? props.readouts.flatMap((entry, readoutIndex) => {
            const readout = simulationReadout(entry, readoutIndex, simulationId);
            return isValidSimulationExpression(readout.expr, parameterIds) ? [readout] : [];
          })
          : [],
      }];
    }
    case "CodingChallenge": return [{
      type: "coding-challenge", id: contractId(text(props.id, id), id), title: text(props.title, "Coding challenge"),
      prompt: text(props.prompt), language: text(props.language) as UiCodingChallengeNode["language"],
      starterCode: text(props.starterCode), entrypoint: text(props.entrypoint),
      tests: (Array.isArray(props.tests) ? props.tests : []) as UiCodingChallengeNode["tests"],
      ...(optionalText(props.hint) ? { hint: text(props.hint) } : {}),
    }];
    case "Lab": return [{
      type: "lab", id: contractId(text(props.id, id), id), title: text(props.title), brief: text(props.brief),
      adapter: props.adapter as UiLabNode["adapter"], checkpoints: props.checkpoints as UiLabNode["checkpoints"],
    }];
    case "MusicLab": return [{
      type: "music-lab", id: contractId(text(props.id, id), id), title: text(props.title, "Music lab"), code: text(props.code),
      ...(optionalText(props.brief) ? { brief: text(props.brief) } : {}),
      ...(props.controls !== undefined ? { controls: props.controls as UiSimulationParameter[] } : {}),
      ...(props.visualization !== undefined ? { visualization: props.visualization as "pianoroll" | "scope" } : {}),
    }];
    case "NumberLine":
    case "TenFrame":
    case "PlaceValue":
    case "FractionBars":
    case "CountingArray":
    case "Clock": {
      const model = manipulativeModelFromProps(element.typeName, props);
      if (!model) throw new OpenUISourceError("invalid", `${element.typeName} needs at least one usable model entry.`);
      const prompt = optionalText(props.prompt)?.trim();
      const brief = optionalText(props.brief)?.trim();
      return [{
        type: "manipulative", id: contractId(text(props.id, id), id), title: text(props.title, MANIPULATIVE_TITLES[model.kind]),
        ...(brief ? { brief } : {}), ...(prompt ? { prompt } : {}), model,
      }];
    }
    case "StateMachine":
    case "Construction":
    case "FractionLine":
    case "EquationWorkbench":
    case "PermutationLab":
    case "LinkedModel":
    case "SortBoard":
    case "DataExplorer":
    case "PlanTimeline":
    case "EvidenceBoard":
    case "Anatomy3D":
    case "PharmLab":
    case "MethodsLab":
    case "PhysicsLab": {
      const kind = interactiveKindForComponent(element.typeName)!;
      // Structural bounds only; each component's semantic validator runs in the web renderer.
      if (!isInteractiveConfig(props.config)) throw new OpenUISourceError("invalid", `${element.typeName} needs a JSON config object within the shared bounds.`);
      const brief = optionalText(props.brief)?.trim();
      return [{
        type: "interactive", id: contractId(text(props.id, id), id), kind,
        title: optionalText(props.title)?.trim() || INTERACTIVE_TITLES[kind],
        ...(brief ? { brief } : {}), config: props.config,
      }];
    }
    case "AudioResponse":
    case "VideoResponse": return [taskNode("practice", id, props, props.brief, props.criteria, undefined, {
      format: "text", label: "What would you improve on your next attempt?", placeholder: "Replay your attempt, notice one thing, and explain your next step.",
      capture: { kind: element.typeName === "AudioResponse" ? "audio" : "video", ...(props.timeLimitSeconds !== undefined ? { timeLimitSeconds: props.timeLimitSeconds as number } : {}) },
    })];
    case "Assignment": return [taskNode("assignment", id, props, props.brief, props.criteria, props.steps, { format: "text", label: "Your submission", placeholder: "Paste or describe the work you produced." })];
    case "Practice": return [taskNode("practice", id, props, props.brief, undefined, props.exercises, { format: "text", label: "What happened while you practised?", placeholder: "Where did you get stuck, and what did you notice?" })];
    case "Draft": return [taskNode("draft", id, props, props.prompt, props.rubric, undefined, {
      format: "text",
      label: "Your draft",
      placeholder: "Write your draft here.",
      ...(positiveNumber(props.targetWords) !== undefined ? { targetWords: positiveNumber(props.targetWords)! } : {}),
    })];
    case "Fieldwork": return [taskNode("fieldwork", id, props, props.objective, undefined, props.protocol, { format: "text", label: "Your findings", placeholder: "Record what you observed, and anything that surprised you." })];
    case "Connect": return [taskNode("connect", id, props, props.idea, undefined, props.actions, { format: "text", label: "What happened when you shared it?", placeholder: "Where did you take it, what did people say, and what changed in your own understanding?" })];
    // A meeting time is the natural "due" moment; the debrief stays open after it.
    case "PersonBrief": return [taskNode("person", id, { ...props, title: props.name, dueAt: props.meetingAt }, props.profile, props.sources, props.questions, { format: "text", label: "After you talk: what did you learn?", placeholder: "What surprised you, what did they care about, and what will you follow up on?" })];
    case "SharedNotes": return [{ type: "notes", id: contractId(text(props.id, id), id), title: text(props.title, "Learner notes"), value: text(props.initialValue), ...(optionalText(props.placeholder) ? { placeholder: text(props.placeholder) } : {}) }];
    default: throw new OpenUISourceError("unsupported", `OpenUI component ${element.typeName} has no shared semantic mapping.`);
  }
}

function compile(source: string, options: CompileSharedOpenUIOptions): UiDocument {
  if (!source.trim()) throw new OpenUISourceError("partial", "OpenUI source is empty.");
  if (source.length > MAX_SOURCE_LENGTH) throw new OpenUISourceError("invalid", "OpenUI source exceeds the shared size limit.");
  if (/[^\x09\x0a\x0d\x20-\uffff]/u.test(source)) throw new OpenUISourceError("unsafe", "OpenUI source contains unsupported control characters.");
  if (/^\s*@/mu.test(source)) throw new OpenUISourceError("unsafe", "OpenUI directives are not allowed.");
  const root = buildElements(new SourceParser(source).parse());
  const content = root.props.content;
  if (!Array.isArray(content) || !content.every((entry) => isRecord(entry) && entry.kind === "element")) {
    throw new OpenUISourceError("invalid", "OpenUI LearningSurface content is invalid.");
  }
  const at = options.updatedAt ?? options.createdAt ?? new Date().toISOString();
  const document: UiDocument = {
    schemaVersion: UI_CONTRACT_VERSION,
    id: contractId(options.documentId, "openui-document"),
    revision: options.revision ?? 0,
    lifecycle: "ready",
    retention: options.retention ?? retentionValue(root.props.lifecycle) ?? "ephemeral",
    supportedSurfaces: ["web", "desktop", "mobile", "terminal"],
    ...(optionalText(root.props.title) ? { title: text(root.props.title) } : {}),
    ...(optionalText(root.props.description) ? { description: text(root.props.description) } : {}),
    nodes: content.flatMap((entry, index) => mapElement(entry as unknown as SourceElement, index)),
    createdAt: options.createdAt ?? at,
    updatedAt: at,
  };
  if (!validateUiDocument(document)) throw new OpenUISourceError("invalid", "Compiled OpenUI document does not satisfy the shared learner contract.");
  return document;
}

/** Compile inert OpenUI data syntax into the canonical contract without evaluating JavaScript or HTML. */
export function tryCompileOpenUISourceToSharedDocument(source: string, options: CompileSharedOpenUIOptions): OpenUISourceCompileResult {
  try {
    return { ok: true, document: compile(source, options) };
  } catch (error) {
    if (error instanceof OpenUISourceError) return { ok: false, kind: error.kind, message: error.message, source };
    return { ok: false, kind: "invalid", message: "OpenUI source could not be compiled safely.", source };
  }
}

/** Compatibility wrapper for consumers that already use a throwing compiler API. */
export function compileOpenUISourceToSharedDocument(source: string, options: CompileSharedOpenUIOptions): UiDocument {
  const result = tryCompileOpenUISourceToSharedDocument(source, options);
  if (!result.ok) throw new Error(result.message);
  return result.document;
}
