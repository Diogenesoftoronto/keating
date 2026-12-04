/**
 * What the judge needs, and no more.
 *
 * The tutor reads a learner's complete records and the exact transport
 * envelopes of every submission. The judge answers narrow questions about one
 * turn, inside a much smaller window, and every request of a turn carries the
 * same state again. These helpers shrink three things that otherwise crowd the
 * conversation out of that window:
 *
 * - A submitted card arrives as an envelope that repeats the card, the action
 *   and its receipt several times. The judge gets the readable review and,
 *   for the submission under review, the answer and the exercise once.
 * - Learner records grow without limit (every session, every piece of
 *   feedback with the full reply it was about). Each kind gets a fixed share
 *   and keeps its most recent entries, with a count of what was left out.
 * - A tool result is listed under `toolResults`; its copy in the conversation
 *   only needs to hold its place.
 *
 * Nothing here changes what the tutor model receives.
 */
import { LEARNER_RESPONSE_TAG, parseLearnerResponse, resolvedLearnerResponseReview, type LearnerResponseEnvelope } from "../learner-response";

/** The host's clock annotation in front of a message after a long pause. */
const TIME_NOTE = /^\[Keating time note: [^\n]*\]\s*/u;

function review(response: LearnerResponseEnvelope): LearnerResponseEnvelope["review"] {
  // Historical envelopes can carry a stale review; fall back to it only when the payload cannot be read.
  try { return resolvedLearnerResponseReview(response); } catch { return response.review; }
}

function payloadForJudge(response: LearnerResponseEnvelope, detail: "current" | "history"): Record<string, unknown> {
  if (response.kind === "question") {
    const { topic, answers } = response.payload;
    return { ...(topic ? { topic } : {}), ...(detail === "current" ? { answers } : {}) };
  }
  const payload = response.payload;
  const document = payload.document ? { id: payload.document.id, revision: payload.document.revision } : undefined;
  if (detail === "history") return { type: payload.type, ...(document ? { document } : {}) };
  return {
    type: payload.type,
    // The learner's own work (answers, code, graph) exactly as submitted.
    params: payload.params,
    ...(document ? { document } : {}),
    // The exercise as authored, once. The action and receipt repeat it and are dropped.
    ...(payload.kind === "canonical" ? { sourceDocument: payload.sourceDocument } : {}),
  };
}

/**
 * A learner-response envelope as the judge reads it. It stays an envelope (so
 * code that recognises a submission by its tag still does) with the readable
 * review in place of the duplicated transport payload. Any other text, and any
 * envelope that would not get smaller, is returned unchanged.
 */
export function learnerMessageForJudge(text: string, detail: "current" | "history"): string {
  const note = text.match(TIME_NOTE)?.[0] ?? "";
  const response = parseLearnerResponse(text.slice(note.length));
  if (!response) return text;
  const compact = {
    version: 1, kind: response.kind, submittedAt: response.submittedAt,
    ...(response.origin ? { origin: response.origin } : {}),
    review: review(response),
    payload: payloadForJudge(response, detail),
  };
  const next = `${note}<${LEARNER_RESPONSE_TAG} version="1">\n${JSON.stringify(compact)}\n</${LEARNER_RESPONSE_TAG}>`;
  return next.length < text.length ? next : text;
}

/** True when the text (after a clock annotation) is a submitted learner response. */
export function isLearnerSubmission(text: string): boolean {
  return parseLearnerResponse(text.replace(TIME_NOTE, "")) !== null;
}

/** Share of the judge's window, in characters, for each kind of learner record. */
export const JUDGE_EVIDENCE_CHARS = {
  learnerState: 9_000,
  goals: 4_500,
  quizzes: 4_500,
  checks: 4_500,
  reviews: 3_000,
  gaps: 3_000,
} as const;

/** Tried in order until the records fit: shorter strings, then fewer entries per list. */
const TIGHTNESS = [
  { strings: 600, items: 40 }, { strings: 400, items: 24 }, { strings: 280, items: 12 },
  { strings: 200, items: 6 }, { strings: 120, items: 3 },
] as const;

function recency(entry: unknown): number | null {
  if (!entry || typeof entry !== "object") return null;
  const row = entry as Record<string, unknown>;
  for (const key of ["updatedAt", "createdAt", "endedAt", "startedAt"]) {
    const value = row[key];
    const time = typeof value === "number" ? value : typeof value === "string" ? Date.parse(value) : NaN;
    if (Number.isFinite(time)) return time;
  }
  return null;
}

function shrink(value: unknown, level: typeof TIGHTNESS[number], path: string, omitted: Record<string, number>): unknown {
  if (typeof value === "string") return value.length <= level.strings ? value : value.slice(0, level.strings - 1) + "…";
  if (Array.isArray(value)) {
    let rows: readonly unknown[] = value;
    if (rows.length > level.items) {
      // Dated records keep the newest; undated lists are appended to, so their tail is newest.
      rows = rows.every(row => recency(row) !== null)
        ? [...rows].sort((left, right) => recency(right)! - recency(left)!).slice(0, level.items)
        : rows.slice(-level.items);
      const key = path || "entries";
      omitted[key] = (omitted[key] ?? 0) + value.length - rows.length;
    }
    return rows.map(row => shrink(row, level, path, omitted));
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, shrink(entry, level, path ? `${path}.${key}` : key, omitted)]));
  }
  return value;
}

/**
 * Serialise records for the judge within `maxChars`. Records that already fit
 * are sent exactly as stored. Larger ones keep their most recent entries and
 * say how many older ones were left out, so absence is never read as "none".
 */
export function fitJudgeEvidence(value: unknown, maxChars: number): string {
  const full = JSON.stringify(value) ?? "null";
  if (full.length <= maxChars) return full;
  let text = full;
  for (const level of TIGHTNESS) {
    const omitted: Record<string, number> = {};
    const shrunk = shrink(value, level, "", omitted);
    text = JSON.stringify(Object.keys(omitted).length ? { mostRecent: shrunk, olderEntriesOmitted: omitted } : shrunk);
    if (text.length <= maxChars) return text;
  }
  // Still too large at the tightest setting (very many keys): a marked prefix beats an overflowing request.
  return JSON.stringify({ truncatedRecords: text.slice(0, Math.max(0, maxChars - 64)) });
}

/** A past tool result as it appears in the conversation: its place and opening, not a second full copy. */
export const TOOL_PLACEHOLDER_CHARS = 400;
/** A tool result from an earlier learner turn; the current turn's results stay whole. */
export const EARLIER_TOOL_RESULT_CHARS = 1_500;

export function clipForJudge(text: string, limit: number, note: string): string {
  return text.length <= limit ? text : `${text.slice(0, limit).trimEnd()}… [${note}]`;
}
