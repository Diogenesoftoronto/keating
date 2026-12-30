/**
 * The lesson code of the web app, seen as the Rust app sees it: without the
 * fields that only web components need, and short where a result is long. The
 * rule files in `desktop/contract/rules` call these functions.
 */
import {
  addDiagramComponent, connectDiagramComponents, copyDiagramGraph, disconnectDiagramConnection, parseDiagramDraftContent, prepareDiagramSubmission,
  removeDiagramComponent, sequentialDiagramId,
} from "../../../packages/learner-contracts/src/diagram-edit.js";
import { tryCompileOpenUISourceToSharedDocument } from "../../../packages/learner-contracts/src/openui-source.js";
import type { UiManipulativeNode, UiManipulativeState } from "../../../packages/learner-contracts/src/manipulatives.js";
import { answerForQuizResponse } from "../../../packages/learner-contracts/src/question-response.js";
import { parseSimulationExpression } from "../../../packages/learner-contracts/src/simulation-expression.js";
import { validateUiAction, validateUiActionAgainstDocument, validateUiDocument, type UiDocument, type UiQuestionGroupResponse, type UiSimulationNode } from "../../../packages/learner-contracts/src/ui.js";
import { parseSystemDesignSubmission, type SystemDesignSpec } from "../../../packages/learner-contracts/src/system-design.js";
import { parseReviewNotice } from "../../../web/src/keating/judgement/review-notice.js";
import { splitSearchSources } from "../../../web/src/components/web-search-result.js";
import { parseOpenUIMessageSegments } from "../../../web/src/keating/openui/segments.js";
import { createOpenUIActionLearnerResponse, serializeLearnerResponse } from "../../../web/src/keating/learner-response.js";
import { sampleSimulation } from "../../../web/src/components/simulation/sampling.js";
import { buildExamCompletion, examResponseHasAnswer, examTiming, moveExamClock, startExamClock, type ExamNode } from "../../../web/src/components/exam/attempt.js";
import { chatAnswerIntent, chatAnswerItem } from "../../../web/src/keating/openui/chat-answer.js";
import { loadManipulativeState, manipulativeStateKey, saveManipulativeState } from "../../../web/src/keating/openui/manipulative-state.js";
import {
  acknowledgeSharedUiActionDelivery, createSharedUiAction, dispatchSharedUiAction, loadSharedUiActionState, loadSimulationState, saveSimulationState,
  sharedUiActionStateKey, simulationDefaultValues, simulationDefaultView, simulationShareIntent, simulationStateKey, unpackSharedUiActionState, type SharedUiActionIntent,
} from "../../../web/src/keating/openui/shared-actions.js";
import { migrateOpenUISourceStateToSharedDocument } from "../../../web/src/keating/openui/source-state.js";
import type { KeatingOpenUIAction, OpenUIDocumentMetadata, OpenUIDocumentScope } from "../../../web/src/keating/openui/types.js";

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
      items.push(Array.isArray(item) ? [...item] : item && typeof item === "object" ? { ...item, ...("id" in item ? { id: name } : {}), ...("planId" in item ? { planId: name } : {}) } : item);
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

/** Which of these changes leave an action that may be saved. */
export const acceptedAction = (action: unknown, changes: Change[]) =>
  changes.flatMap((change, index) => validateUiAction(changed(action, change)) ? [index] : []);

/** Which of these deeds a learner can do with a document. */
export function fitting(whole: UiDocument, intents: SharedUiActionIntent[]) {
  return intents.flatMap((intent, index) => {
    try { return validateUiActionAgainstDocument(createSharedUiAction(whole, intent), whole) ? [index] : []; } catch { return []; }
  });
}

const shelf = (saved: Record<string, unknown>) => {
  const values = new Map(Object.entries(saved).map(([key, value]) => [key, typeof value === "string" ? value : JSON.stringify(value)]));
  return { values, getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => void values.set(key, value) };
};

/** What the web app has saved after some deeds, with every document written out. A step without an intent says that the tutor has heard of the first deed that waits. */
export function worked(whole: UiDocument, steps: Array<{ intent?: SharedUiActionIntent; now: string; sentence?: string }>) {
  const storage = shelf({});
  let current = whole;
  const went = steps.map(({ intent, now, sentence }) => {
    try {
      if (!intent) {
        const waiting = loadSharedUiActionState(storage, current).deliveries.find(({ state }) => state === "pending");
        return acknowledgeSharedUiActionDelivery(storage, current, waiting?.id ?? "", now);
      }
      current = dispatchSharedUiAction(storage, current, intent, now, sentence ? { sessionId: "session", humanFriendlyMessage: sentence } : undefined).document;
      return true;
    } catch { return false; }
  });
  const saved = storage.getItem(sharedUiActionStateKey(whole.id));
  return { went, saved: saved && unpackSharedUiActionState(saved) };
}

/** The work with which a document opens, from what is saved under some names. */
export const resumed = (saved: Record<string, unknown>, whole: UiDocument, legacyIds: string[]) =>
  loadSharedUiActionState(shelf(saved), whole, legacyIds);

/** The document with which an activity opens that was last used in a very old version. */
export function migrated(saved: Record<string, unknown>, source: string, metadata: { id: string; legacyIds: string[]; revision: number }) {
  const result = tryCompileOpenUISourceToSharedDocument(source, { documentId: metadata.id, revision: metadata.revision, retention: "workspace", createdAt: "2026-08-25T10:00:00.000Z" });
  if (!result.ok) throw new Error(result.message);
  return migrateOpenUISourceStateToSharedDocument(shelf(saved), { ...metadata, lifecycle: "workspace" }, source, result.document).document;
}

/** A message to the tutor without the whole documents in it, which `worked` shows. */
function short(action: KeatingOpenUIAction, id: string, submittedAt: string) {
  const [opening, content, closing] = serializeLearnerResponse(createOpenUIActionLearnerResponse(action, { id, submittedAt })).split("\n");
  const { action: _action, sourceDocument, receipt, ...payload } = JSON.parse(content!).payload;
  return { ...JSON.parse(content!), payload, opening, closing, revisions: [sourceDocument?.revision, receipt?.result.resultingDocument.revision] };
}

/** What the tutor hears of a deed. */
export function told(whole: UiDocument, intent: SharedUiActionIntent, sentence: string, metadata: OpenUIDocumentMetadata, fromChat: boolean) {
  const now = "2026-08-25T10:05:00.000Z";
  const { action, sourceDocument, receipt } = dispatchSharedUiAction(shelf({}), whole, intent, now, { sessionId: metadata.sessionId!, humanFriendlyMessage: sentence });
  const { schemaVersion: _version, documentId, documentRevision: _revision, idempotencyKey, ...params } = action;
  return short({
    kind: "canonical", type: action.type, humanFriendlyMessage: sentence, ...(fromChat ? { origin: "chat" as const } : {}), params,
    document: { ...metadata, id: sourceDocument.id, revision: sourceDocument.revision }, action, sourceDocument, receipt,
  }, `openui:${documentId}-${idempotencyKey}`, now);
}

/** How the tutor is asked to write an activity again. */
export const askedAgain = (reason: string, failureKind: string, attempt: number, document: OpenUIDocumentMetadata) => short({
  kind: "legacy", type: "regenerate-interaction", humanFriendlyMessage: "This interaction could not be built and needs regenerating",
  params: { interaction: "regenerate", reason, failureKind, attempt, maxAttempts: 3 }, document,
}, "learner:repair-1", "2026-08-25T10:05:00.000Z");

/** A simulation with changed settings: the view it opens on, what is kept, what is shared and the graph. */
export function explored(node: UiSimulationNode, settings: Record<string, number>, view: { parameterId?: string; readoutId?: string }) {
  const storage = shelf({});
  const start = simulationDefaultView(node);
  const state = { values: { ...simulationDefaultValues(node), ...settings }, ...start, ...view };
  saveSimulationState(storage, "Lektion é/1", node, state);
  const parsed = parseSimulationExpression(node.readouts.find(({ id }) => id === state.readoutId)!.expr, node.parameters.map(({ id }) => id));
  const curve = sampleSimulation(node.parameters.find(({ id }) => id === state.parameterId)!, parsed.ok ? parsed.node : undefined, state.values);
  const [[key, saved]] = [...storage.values] as [[string, string]];
  return { start, key, saved: JSON.parse(saved), share: simulationShareIntent(node, state), curve: curve.map(({ x, y }) => [x, y ?? null]) };
}

/** The settings with which a simulation opens again. */
export function resettled(node: UiSimulationNode, saved: unknown) {
  const { values, parameterId, readoutId } = loadSimulationState(shelf({ [simulationStateKey("lesson", node.id)]: saved }), "lesson", node);
  return { values, ...simulationDefaultView(node), ...(parameterId ? { parameterId } : {}), ...(readoutId ? { readoutId } : {}) };
}

/** What is kept of a model to count with, and with what it opens again. */
export function counted(node: UiManipulativeNode, state: UiManipulativeState) {
  const storage = shelf({});
  saveManipulativeState(storage, "Lektion é/1", node, state);
  const [[key, saved]] = [...storage.values] as [[string, string]];
  return { key, saved: JSON.parse(saved) };
}
export const recounted = (node: UiManipulativeNode, saved: unknown) => loadManipulativeState(shelf({ [manipulativeStateKey("lesson", node.id)]: saved }), "lesson", node);

export { answeredMessage } from "../../../web/src/keating/openui/chat-answer.js";

/** What a card would hand in for an answer that is typed into the chat. */
export function typed(whole: UiDocument, nodeId: string, sentence: string) {
  const item = chatAnswerItem(whole, nodeId);
  const intent = item && chatAnswerIntent(item, sentence);
  return intent ? { intent, sentence: item.humanFriendlyMessage, label: item.label } : null;
}

/** An exam from start to end, with what is handed in. The clock starts at 1000. */
export function examined(node: ExamNode, steps: Array<{ at: number; go?: number | null; answer?: UiQuestionGroupResponse; ready?: boolean; flag?: boolean }>, end: number) {
  let clock = startExamClock(1000, node.examTimeLimit ?? 1800, node.questions[0]?.id);
  let index = 0;
  const responses: Record<string, UiQuestionGroupResponse> = {}, ready: Record<string, boolean> = {}, flagged: string[] = [];
  for (const { at, go, answer, ready: isReady, flag } of steps) {
    if (go !== undefined) { clock = moveExamClock(clock, go === null ? undefined : node.questions[go]!.id, at); index = go ?? index; }
    if (answer) { responses[answer.questionId] = answer; ready[answer.questionId] = isReady ?? true; }
    if (flag) flagged.push(node.questions[index]!.id);
  }
  const answers = Object.fromEntries(Object.entries(responses).filter(([, response]) => examResponseHasAnswer(response)).map(([id, response]) => [id, answerForQuizResponse(response)]));
  return buildExamCompletion({ documentId: "lesson", node, answers, flagged, ready, timing: examTiming(clock, end), timedOut: end >= clock.deadlineAt });
}

/** A diagram after some changes, and what is handed in of it. */
export function drawn(spec: SystemDesignSpec, steps: Array<[how: "add" | "connect" | "remove" | "disconnect", ...names: string[]]>, explanation: string) {
  const graph = steps.reduce((graph, [how, one, two, three]) => {
    if (how === "add") return addDiagramComponent(graph, { label: one!, kind: two! }, sequentialDiagramId);
    if (how === "connect") return connectDiagramComponents(graph, { from: one!, to: two!, label: three }, sequentialDiagramId);
    return how === "remove" ? removeDiagramComponent(graph, one!) : disconnectDiagramConnection(graph, one!);
  }, copyDiagramGraph(spec));
  const prepared = prepareDiagramSubmission(spec, graph, explanation);
  return { graph, handedIn: prepared.ok ? prepared.source : prepared.reason };
}

/** What can be read again of a diagram that was handed in, and of one that is not finished. */
export function redrawn(spec: SystemDesignSpec, handedIn: string) {
  const { graph, checks, explanation } = parseSystemDesignSubmission(handedIn, spec) ?? {};
  return graph ? { graph, checks, explanation } : null;
}
export const drawnBefore = (spec: SystemDesignSpec, draft: unknown) => parseDiagramDraftContent(draft, spec, ["pending"]) ?? null;
