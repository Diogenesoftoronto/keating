/**
 * The lesson code of the web app, seen as the Rust app sees it: without the
 * fields that only web components need, and short where a result is long. The
 * rule files in `desktop/contract/rules` call these functions.
 */
import { tryCompileOpenUISourceToSharedDocument } from "../../../packages/learner-contracts/src/openui-source.js";
import { validateUiDocument, type UiDocument } from "../../../packages/learner-contracts/src/ui.js";
import { parseReviewNotice } from "../../../web/src/keating/judgement/review-notice.js";
import { splitSearchSources } from "../../../web/src/components/web-search-result.js";
import { parseOpenUIMessageSegments } from "../../../web/src/keating/openui/segments.js";
import type { OpenUIDocumentScope } from "../../../web/src/keating/openui/types.js";

export function segments(text: string, scope: OpenUIDocumentScope) {
  return parseOpenUIMessageSegments(text, scope).map((segment) => {
    if (segment.type === "text") return segment.content;
    const { id, legacyIds, lifecycle, revision } = segment.metadata;
    return { id, legacyIds, lifecycle, revision, form: segment.format, source: segment.rawProgram, closed: segment.complete };
  });
}

/** The segments of every beginning of a text, as their lengths: `t12 b30 B64` is text, an open block, a closed one. */
export function arriving(text: string) {
  return Array.from({ length: text.length + 1 }, (_, end) =>
    parseOpenUIMessageSegments(text.slice(0, end), { sessionId: "s", messageId: "m" })
      .map((segment) => segment.type === "text" ? `t${segment.content.length}` : `${segment.complete ? "B" : "b"}${segment.rawProgram.length}`)
      .join(" "));
}

export function shown(reply: string) {
  const notice = parseReviewNotice(reply);
  const { text, sites } = splitSearchSources(notice?.text ?? reply);
  return { notice: notice?.kind ?? null, text: text.trim(), sources: sites.map(({ title, url }) => ({ title, url })) };
}

/** The document that a program describes, or why it describes none. */
export function compiled(source: string) {
  const result = tryCompileOpenUISourceToSharedDocument(source, { documentId: "Lesson 1", revision: 2, retention: "resumable", createdAt: "2026-08-25T10:00:00.000Z" });
  return result.ok ? result.document : `${result.kind}: ${result.message}`;
}

/** What every beginning of a program gives, written down where it changes. */
export function beginnings(source: string) {
  const outcomes = Array.from({ length: source.length + 1 }, (_, end) => {
    const result = compiled(source.slice(0, end));
    return typeof result === "string" ? result : `${result.nodes.length} nodes`;
  });
  return outcomes.flatMap((outcome, end) => outcome === outcomes[end - 1] ? [] : [`${end} ${outcome}`]);
}

/**
 * A change to a node: a value for a field, no value to take the field or the item away, or
 * a number of items for a list, which then grows by copies of its last item.
 */
type Change = [path: string, value?: unknown, how?: "grow"];

const document = (node: unknown): unknown => ({
  schemaVersion: 1, id: "lesson", revision: 0, lifecycle: "ready", supportedSurfaces: ["web"], nodes: [node],
  createdAt: "2026-08-25T10:00:00.000Z", updatedAt: "2026-08-25T10:00:00.000Z",
});

export function changed(node: unknown, [path, value, how]: Change): unknown {
  const steps = path.split(".");
  const last = steps.pop()!;
  const copy = structuredClone(node) as any;
  const place = steps.reduce((part, step) => part[step], copy);
  if (how === "grow") {
    const items = place[last];
    const item = items.at(-1);
    while (items.length < (value as number)) {
      const name = `n${items.length}`;
      items.push(item && typeof item === "object" ? { ...item, ...("id" in item ? { id: name } : {}), ...("planId" in item ? { planId: name } : {}) } : item);
    }
  } else if (value === undefined) Array.isArray(place) ? place.splice(Number(last), 1) : delete place[last];
  else place[last] = value;
  return copy;
}

/** The check stumbles over some values, such as `null` in a list. Whoever calls it takes that for a refusal. */
const isValid = (value: unknown): boolean => {
  try { return validateUiDocument(value); } catch { return false; }
};

/** Which of these changes leave a node that may be shown. The node itself has to be one. */
export function accepted(node: unknown, changes: Change[]) {
  if (!isValid(document(node))) return "The node itself is refused.";
  return changes.flatMap((change, index) => isValid(document(changed(node, change))) ? [index] : []);
}

/** The same for the fields of a document. */
export const acceptedDocument = (whole: UiDocument, changes: Change[]) =>
  changes.flatMap((change, index) => isValid(changed(whole, change)) ? [index] : []);
