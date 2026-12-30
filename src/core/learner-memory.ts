import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { chmod, lstat, mkdir, open, rename, rm } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { learnerMemoryPath } from "./paths.js";
import { withLock } from "./state-file.js";
import { isAcceptedMemoryAdmissionDecision, isConsistentMemoryAdmissionDecision, type MemoryAdmissionDecision } from "../../packages/learner-contracts/src/judgement/memory-admission.js";
import type { CalibrationTable } from "../../packages/learner-contracts/src/judgement/projections.js";
import { quizResponseForAnswer, responseForQuestionAction } from "../../packages/learner-contracts/src/question-response.js";
import type { UiAction, UiDocumentNode, UiQuestion, UiQuestionGroupResponse } from "../../packages/learner-contracts/src/ui.js";
import { LEARNER_ACTIVITY_MESSAGE, learnerMessage, quotesLearner, type TextRange } from "../../shared/learner-words.js";

// Matches the browser's existing four categories, with a narrow category for current study context.
export const LEARNER_MEMORY_CATEGORIES = ["motivation", "communication-preference", "learning-preference", "interest", "study-context"] as const;
export type LearnerMemoryCategory = typeof LEARNER_MEMORY_CATEGORIES[number];
export interface LearnerMemoryFact {
  id: string;
  category: LearnerMemoryCategory;
  value: string;
  source: "explicit" | "observed";
  evidence: string;
  confidence: number;
  createdAt: number;
  updatedAt: number;
  supersedesId?: string;
  provenance: { sessionId: string; messageId: string; quoteSha256: string };
  /** Model admission remains proxy evidence, even though the legacy source enum is observed. */
  judgement?: MemoryAdmissionDecision;
}
export interface LearnerMemoryInput {
  category: LearnerMemoryCategory;
  value: string;
  source: "explicit" | "observed";
  evidence: string;
  confidence?: number;
  supersedes_id?: string;
}
export interface LearnerMemorySession {
  getSessionId(): string;
  getBranch(): readonly unknown[];
}

function canonical(value: unknown): string {
  const sort = (value: unknown): unknown => Array.isArray(value) ? value.map(sort)
    : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, value]) => [key, sort(value)])) : value;
  return JSON.stringify(sort(value));
}
/** Snapshot identity used to reject a review of facts that changed before admission. */
export function learnerMemoryDigest(facts: readonly LearnerMemoryFact[]): string {
  return createHash("sha256").update(canonical(facts)).digest("hex");
}

function savedJudgementValid(fact: LearnerMemoryFact): boolean {
  const decision = fact.judgement;
  if (decision === undefined) return true;
  return isConsistentMemoryAdmissionDecision(decision) && fact.source === "observed"
    && fact.category === decision.category && fact.value === decision.candidate.evidence && fact.evidence === decision.candidate.evidence
    && fact.confidence === Math.min(0.65, decision.probability!)
    && fact.provenance.sessionId === decision.candidate.sessionId && fact.provenance.messageId === decision.candidate.messageId
    && fact.provenance.quoteSha256 === createHash("sha256").update(fact.evidence).digest("hex");
}

function boundedText(value: unknown, max: number, label: string): string {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max) throw new Error(`learner_memory_invalid_${label}`);
  return value.trim();
}

/** One learner message of a chat branch, and the ranges of it the learner wrote themselves. */
export function learnerBranchMessage(entry: unknown): { id: string; text: string; words: TextRange[] } | undefined {
  const { type, id, message } = (entry ?? {}) as { type?: unknown; id?: unknown; message?: { role?: unknown; content?: unknown } };
  return type === "message" && message?.role === "user" && typeof id === "string" ? { id, ...learnerMessage(message) } : undefined;
}

/** What the learner typed and which options they took in an activity they handed in on the terminal. The rest of that entry is the tutor's document. */
function learnerActivityAnswers(entry: unknown): { id: string; typed: string[]; chosen: string[] } | undefined {
  const { type, id, customType, content } = (entry ?? {}) as { type?: unknown; id?: unknown; customType?: unknown; content?: unknown };
  if (type !== "custom_message" || customType !== LEARNER_ACTIVITY_MESSAGE || typeof id !== "string") return undefined;
  const { text } = learnerMessage({ content });
  let sent: { activity?: UiDocumentNode; response: UiAction };
  try { sent = JSON.parse(text.slice(text.indexOf('{"activity":'))); } catch { return undefined; }
  const { activity: node, response: action } = sent;
  const questions = node?.type === "quiz" || node?.type === "question-group" ? node.questions : node?.type === "question" ? [node] : [];
  const responses = questions.flatMap((question): Array<[UiQuestion, UiQuestionGroupResponse]> => {
    if (action.type === "submit-answer" || action.type === "choose-option") return [[question, responseForQuestionAction(action, question)]];
    if (action.type === "submit-question-group") return action.responses.filter(({ questionId }) => questionId === question.id).map((response) => [question, response]);
    if (action.type === "complete-quiz") return action.answers.filter(({ questionId }) => questionId === question.id).map(({ answer }) => [question, quizResponseForAnswer(question, answer)]);
    return [];
  });
  const typed: string[] = [], chosen: string[] = [];
  const label = (question: UiQuestion, optionId: string) => question.choices?.find((choice) => choice.id === optionId)?.label ?? [];
  for (const [question, response] of responses) {
    if (response.type === "text") typed.push(response.answer);
    else if (response.type === "blanks") typed.push(...response.answers);
    else if (response.type === "choice") { chosen.push(...response.optionIds.flatMap((optionId) => label(question, optionId))); if (response.text) typed.push(response.text); }
    else if (response.type === "rows") typed.push(...response.rows.flatMap(({ reason }) => reason ?? []));
  }
  return { id, typed, chosen };
}

/**
 * Ground a quoted span in the learner's own words, never in a file or passage they sent, a reply, a tool result or a supplied session ID.
 * With `choices`, the full text of an option they took in an activity counts too: their answer, though not their wording.
 */
export function groundLearnerMemoryEvidence(session: LearnerMemorySession, evidence: string, { choices = false } = {}): LearnerMemoryFact["provenance"] {
  if (!session || typeof session.getSessionId !== "function" || typeof session.getBranch !== "function") throw new Error("learner_memory_session_required");
  const sessionId = boundedText(session.getSessionId(), 200, "session");
  for (const entry of [...session.getBranch()].reverse()) {
    const message = learnerBranchMessage(entry);
    const activity = message ? undefined : learnerActivityAnswers(entry);
    if ((message && quotesLearner(message, evidence)) || activity?.typed.some((answer) => answer.includes(evidence)) || (choices && activity?.chosen.includes(evidence))) {
      return { sessionId, messageId: (message ?? activity)!.id, quoteSha256: createHash("sha256").update(evidence).digest("hex") };
    }
  }
  throw new Error("learner_memory_evidence_not_in_learner_message");
}

const MAX_MEMORY_BYTES = 2 * 1024 * 1024;
function assertOwned(metadata: { uid: number; nlink?: number }): void {
  if ((process.getuid && metadata.uid !== process.getuid()) || (metadata.nlink !== undefined && metadata.nlink !== 1)) {
    throw new Error("learner_memory_private_storage_required");
  }
}
async function memoryDirectory(cwd: string, target: string, create: boolean): Promise<boolean> {
  const root = resolve(cwd); const parts = relative(root, dirname(target)).split(sep);
  if (parts.some(part => !part || part === "..")) throw new Error("learner_memory_invalid_path");
  let path = root;
  for (const part of parts) {
    path = join(path, part);
    if (create) await mkdir(path, { mode: 0o700 }).catch(error => { if (error.code !== "EEXIST") throw error; });
    const metadata = await lstat(path).catch(error => { if (error.code === "ENOENT") return null; throw error; });
    if (!metadata) return false;
    if (!metadata.isDirectory() || metadata.isSymbolicLink()) throw new Error("learner_memory_invalid_path");
    assertOwned({ uid: metadata.uid });
  }
  if (create && process.platform !== "win32") await chmod(dirname(target), 0o700);
  return true;
}
interface SavedMemory {
  facts: LearnerMemoryFact[];
  /** Where forgotten and corrected facts came from, never what they said. An automatic review must not save them again. */
  forgotten: LearnerMemoryFact["provenance"][];
}
const FORGOTTEN_LIMIT = 256;
const provenanceValid = (value: any): value is LearnerMemoryFact["provenance"] => typeof value?.sessionId === "string"
  && typeof value.messageId === "string" && /^[a-f0-9]{64}$/.test(value.quoteSha256);
async function loadMemoryFile(target: string): Promise<SavedMemory> {
  const file = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)).catch(error => {
    if (error.code === "ENOENT") return null; throw error;
  });
  if (!file) return { facts: [], forgotten: [] };
  let raw: unknown;
  try {
    const metadata = await file.stat(); assertOwned(metadata);
    if (!metadata.isFile() || metadata.size > MAX_MEMORY_BYTES) throw new Error("learner_memory_invalid_file");
    if (process.platform !== "win32") await file.chmod(0o600);
    const text = await file.readFile("utf8");
    if (Buffer.byteLength(text) > MAX_MEMORY_BYTES) throw new Error("learner_memory_invalid_file");
    raw = JSON.parse(text);
  } finally { await file.close(); }
  const record = raw as { schemaVersion?: unknown; facts?: unknown; forgotten?: unknown } | null;
  if (!record || record.schemaVersion !== 1 || !Array.isArray(record.facts) || record.facts.length > 128) throw new Error("learner_memory_invalid_file");
  for (const fact of record.facts) {
    if (!fact || typeof fact !== "object" || !/^lm-[a-f0-9-]{36}$/.test(fact.id)
      || !LEARNER_MEMORY_CATEGORIES.includes(fact.category) || !["explicit", "observed"].includes(fact.source)
      || typeof fact.value !== "string" || !fact.value.trim() || fact.value.length > 240
      || typeof fact.evidence !== "string" || !fact.evidence.trim() || fact.evidence.length > 500
      || !Number.isFinite(fact.confidence) || fact.confidence < 0 || fact.confidence > (fact.source === "observed" ? 0.65 : 1)
      || !Number.isFinite(fact.createdAt) || !Number.isFinite(fact.updatedAt)
      || !provenanceValid(fact.provenance)) throw new Error("learner_memory_invalid_file");
    if (!savedJudgementValid(fact)) throw new Error("learner_memory_invalid_judgement");
  }
  if (new Set(record.facts.map((fact) => fact.id)).size !== record.facts.length) throw new Error("learner_memory_duplicate_ids");
  return { facts: record.facts, forgotten: Array.isArray(record.forgotten) ? record.forgotten.filter(provenanceValid) : [] };
}

export interface LearnerMemoryAdmissionOptions {
  /** Must come from the host's verified calibration artifact, never from a model response. */
  calibration: CalibrationTable;
  expectedMemorySha256?: string;
  isCurrent: () => boolean;
  now?: () => number;
}

function exactAdmissionSource(decision: MemoryAdmissionDecision, session: LearnerMemorySession): void {
  const source = decision.candidate;
  if (session.getSessionId() !== source.sessionId) throw new Error("learner_memory_source_changed");
  const entries = session.getBranch().filter((entry: any) => entry?.id === source.messageId);
  const message = entries.length === 1 ? learnerBranchMessage(entries[0]) : undefined;
  if (!message || message.text !== source.message || message.text.slice(source.start, source.end) !== source.evidence
    || !message.words.some(({ start, end }) => source.start >= start && source.end <= end)) throw new Error("learner_memory_source_changed");
}
function comparable(left: MemoryAdmissionDecision, right: MemoryAdmissionDecision): boolean {
  return canonical(left.backend) === canonical(right.backend) && canonical(left.questions) === canonical(right.questions);
}

/** One atomic ranked admission. Unknown ranks and learner-stated facts are protected. */
export async function admitJudgedLearnerMemory(cwd: string, decisions: readonly MemoryAdmissionDecision[], session: LearnerMemorySession,
  options: LearnerMemoryAdmissionOptions): Promise<{ saved: LearnerMemoryFact[]; evictedIds: string[]; skipped: number }> {
  if (!Array.isArray(decisions) || decisions.length > 32 || typeof options.isCurrent !== "function") throw new Error("learner_memory_invalid_admission");
  const snapshot = structuredClone(decisions);
  const calibration = structuredClone(options.calibration);
  const isCurrent = options.isCurrent;
  const expectedMemorySha256 = options.expectedMemorySha256;
  const clock = options.now ?? Date.now;
  const accepted = snapshot.filter(decision => decision.accepted);
  if (accepted.some(decision => !isAcceptedMemoryAdmissionDecision(decision, calibration))) throw new Error("learner_memory_invalid_admission");
  if (new Set(accepted.map(decision => decision.candidate.id)).size !== accepted.length) throw new Error("learner_memory_invalid_admission");
  const guard = () => {
    if (!isCurrent()) throw new Error("learner_memory_source_changed");
    for (const decision of accepted) exactAdmissionSource(decision, session);
  };
  guard();
  return mutate(cwd, ({ facts, forgotten }) => {
    if (expectedMemorySha256 !== undefined && expectedMemorySha256 !== learnerMemoryDigest(facts)) throw new Error("learner_memory_source_changed");
    const now = clock();
    if (!Number.isSafeInteger(now) || now < 0) throw new Error("learner_memory_invalid_timestamp");
    const result = { saved: [] as LearnerMemoryFact[], evictedIds: [] as string[], skipped: snapshot.length - accepted.length };
    for (const decision of [...accepted].sort((a, b) => b.probability! - a.probability! || a.candidate.id.localeCompare(b.candidate.id))) {
      const category = decision.category as LearnerMemoryCategory;
      const { evidence: value, sessionId, messageId } = decision.candidate;
      const quoteSha256 = createHash("sha256").update(value).digest("hex");
      if (forgotten.some(source => source.quoteSha256 === quoteSha256 || (source.sessionId === sessionId && source.messageId === messageId))) { result.skipped++; continue; }
      const existing = facts.find(fact => fact.category === category && fact.value.toLocaleLowerCase() === value.toLocaleLowerCase());
      if (existing && (existing.source === "explicit" || !existing.judgement || !comparable(existing.judgement, decision)
        || existing.judgement.probability! >= decision.probability!)) { result.skipped++; continue; }
      if (existing && now < existing.updatedAt) throw new Error("learner_memory_invalid_timestamp");
      if (!existing && facts.length >= 128) {
        const removable = facts.filter(fact => fact.source === "observed" && fact.judgement && comparable(fact.judgement, decision)
          && fact.judgement.probability! < decision.probability!)
          .sort((a, b) => a.judgement!.probability! - b.judgement!.probability! || a.updatedAt - b.updatedAt || a.id.localeCompare(b.id));
        const remove = removable[0];
        if (!remove) { result.skipped++; continue; }
        facts.splice(facts.indexOf(remove), 1); result.evictedIds.push(remove.id);
      }
      const fact: LearnerMemoryFact = { id: existing?.id ?? `lm-${randomUUID()}`, category, value, source: "observed", evidence: value,
        confidence: Math.min(0.65, decision.probability!), createdAt: existing?.createdAt ?? now, updatedAt: now,
        provenance: { sessionId, messageId, quoteSha256 }, judgement: structuredClone(decision),
        ...(existing?.supersedesId ? { supersedesId: existing.supersedesId } : {}) };
      if (existing) facts.splice(facts.indexOf(existing), 1, fact); else facts.push(fact);
      result.saved.push(structuredClone(fact));
    }
    return result;
  }, guard);
}

export async function loadLearnerMemory(cwd: string): Promise<LearnerMemoryFact[]> {
  const target = resolve(learnerMemoryPath(cwd));
  if (!await memoryDirectory(cwd, target, false)) return [];
  const { facts } = await loadMemoryFile(target);
  if (resolve(learnerMemoryPath(cwd)) !== target) throw new Error("learner_memory_source_changed");
  return facts;
}

async function mutate<T>(cwd: string, operation: (memory: SavedMemory) => T, guard?: () => void): Promise<T> {
  const target = resolve(learnerMemoryPath(cwd));
  const current = () => {
    if (resolve(learnerMemoryPath(cwd)) !== target) throw new Error("learner_memory_source_changed");
    guard?.();
  };
  current(); await memoryDirectory(cwd, target, true); current();
  return withLock(`${target}.lock`, "learner_memory_busy_retry_later", async () => {
    const temporary = `${target}.${randomUUID()}.tmp`;
    try {
      const memory = await loadMemoryFile(target), { facts, forgotten } = memory; current();
      const before = JSON.stringify(memory);
      const result = operation(memory);
      current();
      if (before === JSON.stringify(memory)) return result;
      const payload = `${JSON.stringify({ schemaVersion: 1, facts, ...(forgotten.length ? { forgotten: forgotten.slice(-FORGOTTEN_LIMIT) } : {}) }, null, 2)}\n`;
      if (Buffer.byteLength(payload) > MAX_MEMORY_BYTES || facts.length > 128) throw new Error("learner_memory_capacity_reached");
      const file = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600);
      try { await file.writeFile(payload); await file.sync(); }
      finally { await file.close(); }
      await memoryDirectory(cwd, target, false); current();
      await rename(temporary, target);
      const directory = await open(dirname(target), constants.O_RDONLY);
      try { await directory.sync(); } finally { await directory.close(); }
      return result;
    } finally { await rm(temporary, { force: true }); }
  }, 5_000);
}

export async function rememberLearnerMemory(cwd: string, input: LearnerMemoryInput, session: LearnerMemorySession): Promise<LearnerMemoryFact> {
  input = structuredClone(input);
  if (!LEARNER_MEMORY_CATEGORIES.includes(input.category) || !["explicit", "observed"].includes(input.source)) throw new Error("learner_memory_invalid_category_or_source");
  const value = boundedText(input.value, 240, "value");
  const evidence = boundedText(input.evidence, 500, "evidence");
  if (input.confidence !== undefined && (!Number.isFinite(input.confidence) || input.confidence < 0 || input.confidence > 1)) throw new Error("learner_memory_invalid_confidence");
  const provenance = groundLearnerMemoryEvidence(session, evidence);
  return mutate(cwd, ({ facts, forgotten }) => {
    const previous = input.supersedes_id === undefined ? undefined : facts.find((fact) => fact.id === input.supersedes_id);
    if (input.supersedes_id !== undefined && !previous) throw new Error("learner_memory_unknown_superseded_id");
    if (previous?.source === "explicit" && input.source !== "explicit") throw new Error("learner_memory_explicit_correction_required");
    const existing = facts.find((fact) => fact.category === input.category && fact.value.toLocaleLowerCase() === value.toLocaleLowerCase());
    if (existing && existing.id !== previous?.id) {
      if (previous) throw new Error("learner_memory_correction_duplicates_active_fact");
      if (existing.source === "explicit" && input.source === "observed") return { ...existing };
      existing.source = input.source;
      existing.confidence = input.source === "explicit" ? 1 : Math.min(0.65, input.confidence ?? 0.45);
      existing.evidence = evidence;
      existing.provenance = provenance;
      delete existing.judgement;
      existing.updatedAt = Date.now();
      return { ...existing };
    }
    if (!previous && facts.length >= 128) throw new Error("learner_memory_capacity_reached");
    const now = Date.now();
    const fact: LearnerMemoryFact = { id: `lm-${randomUUID()}`, category: input.category, value, source: input.source, evidence,
      confidence: input.source === "explicit" ? 1 : Math.min(0.65, input.confidence ?? 0.45), createdAt: now, updatedAt: now, provenance,
      ...(previous ? { supersedesId: previous.id } : {}) };
    if (previous) {
      facts.splice(facts.indexOf(previous), 1);
      forgotten.push(previous.provenance);
    }
    facts.push(fact);
    return fact;
  }, () => {
    if (canonical(groundLearnerMemoryEvidence(session, evidence)) !== canonical(provenance)) throw new Error("learner_memory_source_changed");
  });
}

/** Remove the active fact and its evidence, without promising erasure of historical chat transcripts. */
export async function forgetLearnerMemory(cwd: string, id: string): Promise<{ forgottenId: string }> {
  return mutate(cwd, ({ facts, forgotten }) => {
    const index = facts.findIndex((fact) => fact.id === id);
    if (index < 0) throw new Error("learner_memory_unknown_id");
    forgotten.push(facts[index]!.provenance);
    facts.splice(index, 1);
    return { forgottenId: id };
  });
}
