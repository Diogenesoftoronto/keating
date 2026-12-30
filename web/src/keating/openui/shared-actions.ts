import {
	UI_ACTION_JOURNAL_KIND,
	UI_CONTRACT_VERSION,
	canonicalUiAction,
	compareContractTimestamps,
	receiptForUiAction,
	validateUiAction,
	validateUiActionAgainstDocument,
	validateUiActionJournal,
	validateUiActionResult,
	validateUiDocument,
	type UiAction,
	type UiActionJournal,
	type UiActionReceipt,
	type UiActionResult,
	type UiDocument,
	type UiDocumentNode,
	type UiSimulationNode,
	type UiStudyPlanItem,
	evaluateSimulationExpression,
	parseSimulationExpression,
} from "@keating/learner-contracts";
import type { StorageLike } from "../event-store";
import { lessonEntries, lessonEntriesAtHand, readLessonEntry, removeLessonEntries, writeLessonEntry } from "../lesson-shelf";

const SHARED_ACTION_STATE_PREFIX = "keating:openui-shared-actions:v1:";

type ActionBaseKey = "schemaVersion" | "documentId" | "documentRevision" | "idempotencyKey";

export type SharedUiActionIntent = UiAction extends infer TAction
	? TAction extends UiAction
		? Omit<TAction, ActionBaseKey>
		: never
	: never;

export interface StoredSharedUiActionState {
	version: 1;
	document: UiDocument;
	journal: UiActionJournal;
	deliveries: SharedUiActionDelivery[];
}

export interface SharedUiActionDelivery {
	id: string;
	sessionId: string;
	humanFriendlyMessage: string;
	sourceDocument: UiDocument;
	state: "pending" | "acknowledged";
	createdAt: string;
	acknowledgedAt?: string;
}

export interface SharedUiActionDispatch {
	action: UiAction;
	sourceDocument: UiDocument;
	result: UiActionResult;
	receipt: UiActionReceipt;
	document: UiDocument;
	journal: UiActionJournal;
	deliveries: SharedUiActionDelivery[];
	replayed: boolean;
}

function hashText(value: string): string {
	let hash = 2166136261;
	for (let index = 0; index < value.length; index += 1) {
		hash ^= value.charCodeAt(index);
		hash = Math.imul(hash, 16777619);
	}
	return (hash >>> 0).toString(36);
}

function stableJson(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
	if (!value || typeof value !== "object") return JSON.stringify(value) ?? "null";
	return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
		.map(([key, child]) => `${JSON.stringify(key)}:${stableJson(child)}`)
		.join(",")}}`;
}

export function sharedUiActionStateKey(documentId: string): string {
	return `${SHARED_ACTION_STATE_PREFIX}${encodeURIComponent(documentId)}`;
}

/** The answers given in lessons, for a file that is taken along. */
export const exportLessonAnswers = async (): Promise<Record<string, string>> => Object.fromEntries(await lessonEntries(SHARED_ACTION_STATE_PREFIX));

/** Adds the lessons of such a file that are further along than here. The returned function takes them back. */
export async function importLessonAnswers(entries: Record<string, string>, storage: Pick<StorageLike, "getItem" | "setItem">): Promise<() => Promise<void>> {
	const here = await lessonEntries(SHARED_ACTION_STATE_PREFIX);
	const revision = (key: string, raw: string | undefined) => {
		if (raw === undefined) return -1;
		try {
			const state = unpackSharedUiActionState(raw);
			return isStoredState(state) && key === sharedUiActionStateKey(state.document.id) ? state.document.revision : -1;
		} catch { return -1; }
	};
	const written: string[] = [];
	const undo = async () => {
		await removeLessonEntries((key) => written.includes(key) && !here.has(key));
		for (const key of written) if (here.has(key)) writeLessonEntry(storage, key, here.get(key)!);
	};
	try {
		for (const [key, raw] of Object.entries(entries)) {
			if (typeof raw !== "string" || revision(key, raw) <= revision(key, here.get(key))) continue;
			written.push(key);
			writeLessonEntry(storage, key, raw);
		}
	} catch (error) { await undo(); throw error; }
	return undo;
}

/** Which lesson an entry holds the answers of, and the chats they were sent to. */
export function sharedUiActionEntryOwner(key: string, raw: string): { documentId: string; sessionIds: string[] } | null {
	if (!key.startsWith(SHARED_ACTION_STATE_PREFIX)) return null;
	try {
		const state = unpackSharedUiActionState(raw);
		return isStoredState(state) ? { documentId: state.document.id, sessionIds: (state.deliveries ?? []).map((delivery) => delivery.sessionId) } : null;
	} catch { return null; }
}

export function emptySharedUiActionJournal(documentId: string): UiActionJournal {
	return {
		kind: UI_ACTION_JOURNAL_KIND,
		schemaVersion: UI_CONTRACT_VERSION,
		documentId,
		receipts: [],
	};
}

function isStoredState(value: unknown): value is StoredSharedUiActionState {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	const candidate = value as Partial<StoredSharedUiActionState>;
	return candidate.version === 1
		&& validateUiDocument(candidate.document)
		&& validateUiActionJournal(candidate.journal)
		&& candidate.document.id === candidate.journal.documentId;
}

/** A document written as what differs from the lesson's current one. A number stands for the node at that place in it. */
type PackedDocument = Partial<Omit<UiDocument, "nodes">> & { nodes?: (number | UiDocumentNode)[]; without?: string[] };
interface PackedState {
	version: 2;
	document: UiDocument;
	receipts: { action: UiAction; state: UiActionReceipt["state"]; createdAt: string; updatedAt: string; after?: PackedDocument; result?: UiActionResult }[];
	deliveries: (Omit<SharedUiActionDelivery, "sourceDocument"> & { from: PackedDocument })[];
}

function completedResult(action: UiAction, resultingDocument: UiDocument): UiActionResult {
	return {
		schemaVersion: UI_CONTRACT_VERSION,
		documentId: action.documentId,
		sourceRevision: action.documentRevision,
		actionIdempotencyKey: action.idempotencyKey,
		status: "completed",
		documentLifecycle: resultingDocument.lifecycle,
		resultingDocument,
	};
}

/**
 * Every answer comes with the lesson as it was before and after it. Written out
 * in full, five answers took 13,000 characters, nearly all of them repeated.
 */
export function packSharedUiActionState(state: StoredSharedUiActionState): string {
	const nodes = state.document.nodes.map((node) => JSON.stringify(node));
	const pack = (document: UiDocument): PackedDocument => {
		const packed: Record<string, unknown> = {};
		for (const [key, value] of Object.entries(document)) {
			if (key !== "nodes" && stableJson(value) !== stableJson(state.document[key as keyof UiDocument])) packed[key] = value;
		}
		const places = document.nodes.map((node) => { const place = nodes.indexOf(JSON.stringify(node)); return place < 0 ? node : place; });
		if (places.length !== nodes.length || places.some((place, index) => place !== index)) packed.nodes = places;
		const without = Object.keys(state.document).filter((key) => !(key in document));
		return { ...packed, ...(without.length ? { without } : {}) };
	};
	const packed: PackedState = {
		version: 2,
		document: state.document,
		receipts: state.journal.receipts.map(({ action, state: status, createdAt, updatedAt, result }) => {
			const after = result?.resultingDocument;
			const usual = after && stableJson(result) === stableJson(completedResult(action, after));
			return { action, state: status, createdAt, updatedAt, ...(usual ? { after: pack(after) } : result ? { result } : {}) };
		}),
		deliveries: state.deliveries.map(({ sourceDocument, ...delivery }) => ({ ...delivery, from: pack(sourceDocument) })),
	};
	return JSON.stringify(packed);
}

/** The stored form of a lesson, in whichever version it was written. The caller still has to validate it. */
export function unpackSharedUiActionState(raw: string): unknown {
	const stored = JSON.parse(raw) as PackedState | null;
	if (stored?.version !== 2) return stored;
	const { document } = stored;
	const unpack = ({ nodes, without, ...rest }: PackedDocument): UiDocument => {
		const full = { ...document, ...rest, nodes: nodes ? nodes.map((node) => typeof node === "number" ? document.nodes[node]! : node) : document.nodes };
		for (const key of without ?? []) delete (full as Record<string, unknown>)[key];
		return structuredClone(full);
	};
	return {
		version: 1,
		document,
		journal: {
			...emptySharedUiActionJournal(document.id),
			receipts: stored.receipts.map(({ action, after, result, ...receipt }) => ({
				schemaVersion: UI_CONTRACT_VERSION,
				action,
				actionFingerprint: canonicalUiAction(action),
				...receipt,
				...(after ? { result: completedResult(action, unpack(after)) } : result ? { result } : {}),
			})),
		},
		deliveries: stored.deliveries.map(({ from, ...delivery }) => ({ ...delivery, sourceDocument: unpack(from) })),
	} satisfies StoredSharedUiActionState;
}

/** Shortens lessons that earlier versions wrote out in full. Anything it would not give back exactly stays as it is. */
export function rewriteSharedUiActionEntry(key: string, raw: string): string {
	if (!key.startsWith(SHARED_ACTION_STATE_PREFIX) || raw.startsWith('{"version":2')) return raw;
	try {
		const state: unknown = JSON.parse(raw);
		if (!isStoredState(state)) return raw;
		const full = { ...state, deliveries: state.deliveries ?? [] };
		const packed = packSharedUiActionState(full);
		return stableJson(unpackSharedUiActionState(packed)) === stableJson(full) ? packed : raw;
	} catch { return raw; }
}

function remapActionDocumentId(action: UiAction, documentId: string): UiAction {
	const {
		schemaVersion: _schemaVersion,
		documentId: _documentId,
		documentRevision: _documentRevision,
		idempotencyKey: _idempotencyKey,
		...intent
	} = action;
	const idempotencyKey = `web-ui-${hashText(stableJson({
		documentId,
		documentRevision: action.documentRevision,
		intent,
	}))}`;
	return { ...action, documentId, idempotencyKey } as UiAction;
}

function remapStoredStateDocumentId(
	state: StoredSharedUiActionState,
	documentId: string,
): StoredSharedUiActionState | null {
	const document = { ...state.document, id: documentId };
	const receipts = state.journal.receipts.map((receipt) => {
		const action = remapActionDocumentId(receipt.action, documentId);
		const resultingDocument = receipt.result?.resultingDocument
			? { ...receipt.result.resultingDocument, id: documentId }
			: receipt.result?.resultingDocument;
		const result = receipt.result
			? {
				...receipt.result,
				documentId,
				actionIdempotencyKey: action.idempotencyKey,
				...(resultingDocument ? { resultingDocument } : {}),
			}
			: receipt.result;
		return {
			...receipt,
			action,
			actionFingerprint: canonicalUiAction(action),
			...(result ? { result } : {}),
		};
	});
	const migrated: StoredSharedUiActionState = {
		version: 1,
		document,
		journal: { ...state.journal, documentId, receipts },
		deliveries: (state.deliveries ?? []).map((delivery) => ({
			...delivery,
			id: delivery.id.replace(state.document.id, documentId),
			sourceDocument: { ...delivery.sourceDocument, id: documentId },
		})),
	};
	return isStoredState(migrated) ? migrated : null;
}

/** The id the tutor gave a lesson, without the part that says which message it came in. */
const declaredLessonId = (documentId: string) => /^openui-[0-9a-z]+(.*)$/.exec(documentId)?.[1] ?? null;

/** Lessons the page has shown. Their answers belong to them, not to a second lesson that asks the same. */
const shownLessons = new Set<string>();

/** What a lesson asks and says, whichever message it came in and whenever it was built. */
const lessonContent = ({ id: _id, createdAt: _createdAt, updatedAt: _updatedAt, ...content }: UiDocument) => stableJson(content);

/**
 * Until December 2026 answers given in the visit in which the tutor wrote a lesson were kept under an id that no
 * later visit could work out again. This finds them by the chat they were sent to and the lesson they answer.
 */
function strandedLessonState(sourceDocument: UiDocument, sessionId: string): StoredSharedUiActionState | null {
	const declared = declaredLessonId(sourceDocument.id);
	if (declared === null) return null;
	const found: StoredSharedUiActionState[] = [];
	for (const [key, raw] of lessonEntriesAtHand(SHARED_ACTION_STATE_PREFIX)) {
		if (!raw.includes(sessionId) || !key.endsWith(encodeURIComponent(declared))) continue;
		try {
			const state = unpackSharedUiActionState(raw);
			if (isStoredState(state) && declaredLessonId(state.document.id) === declared && state.deliveries?.some((delivery) => delivery.sessionId === sessionId)) found.push(state);
		} catch { /* Another entry may still be readable. */ }
	}
	// An entry and its copy under a lasting id hold the same first answer: that lesson has its answers already.
	const first = (state: StoredSharedUiActionState) => state.journal.receipts[0]?.createdAt;
	const content = lessonContent(sourceDocument);
	const lost = found.filter((state) => !shownLessons.has(state.document.id) && found.filter((other) => first(other) === first(state)).length === 1
		&& state.deliveries[0] && lessonContent(state.deliveries[0].sourceDocument) === content);
	return lost.sort((left, right) => right.document.revision - left.document.revision)[0] ?? null;
}

/**
 * Load only a strictly validated result newer than the message snapshot. A
 * same-revision content mismatch means the model supplied a competing snapshot,
 * so the message remains authoritative and the stale local journal is ignored.
 */
export function loadSharedUiActionState(
	storage: Pick<StorageLike, "getItem"> & Partial<Pick<StorageLike, "setItem">> | null,
	sourceDocument: UiDocument,
	legacyDocumentIds: readonly string[] = [],
	sessionId?: string,
): StoredSharedUiActionState {
	const fallback = {
		version: 1 as const,
		document: structuredClone(sourceDocument),
		journal: emptySharedUiActionJournal(sourceDocument.id),
		deliveries: [],
	};
	if (!storage || !validateUiDocument(sourceDocument)) return fallback;
	if (sessionId) shownLessons.add(sourceDocument.id);
	try {
		const currentKey = sharedUiActionStateKey(sourceDocument.id);
		for (const candidateId of [sourceDocument.id, ...legacyDocumentIds]) {
			const key = sharedUiActionStateKey(candidateId);
			const raw = readLessonEntry(storage, key);
			if (!raw) continue;
			const parsed = unpackSharedUiActionState(raw);
			if (!isStoredState(parsed) || parsed.document.id !== candidateId) continue;
			const candidate = candidateId === sourceDocument.id
				? { ...parsed, deliveries: parsed.deliveries ?? [] }
				: remapStoredStateDocumentId(parsed, sourceDocument.id);
			if (!candidate) continue;
			const accepted = candidate.document.revision > sourceDocument.revision
				|| (candidate.document.revision === sourceDocument.revision
					&& stableJson(candidate.document) === stableJson(sourceDocument));
			if (!accepted) continue;
			if (key !== currentKey && storage.setItem) {
				writeLessonEntry({ setItem: storage.setItem.bind(storage) }, currentKey, packSharedUiActionState(candidate));
			}
			return structuredClone(candidate);
		}
		const stranded = sessionId ? strandedLessonState(sourceDocument, sessionId) : null;
		const recovered = stranded && remapStoredStateDocumentId(stranded, sourceDocument.id);
		if (recovered) {
			if (storage.setItem) writeLessonEntry({ setItem: storage.setItem.bind(storage) }, currentKey, packSharedUiActionState(recovered));
			return structuredClone(recovered);
		}
		return fallback;
	} catch {
		return fallback;
	}
}

export function createSharedUiAction(document: UiDocument, intent: SharedUiActionIntent): UiAction {
	const idempotencyKey = `web-ui-${hashText(stableJson({
		documentId: document.id,
		documentRevision: document.revision,
		intent,
	}))}`;
	const action = {
		...intent,
		schemaVersion: UI_CONTRACT_VERSION,
		documentId: document.id,
		documentRevision: document.revision,
		idempotencyKey,
	} as UiAction;
	if (!validateUiAction(action)) throw new Error("The OpenUI action is invalid.");
	return action;
}

function updatePlanItems(
	items: readonly UiStudyPlanItem[],
	itemId: string,
	completed: boolean,
): UiStudyPlanItem[] {
	return items.map((item) => ({
		...item,
		...(item.id === itemId
			? { status: completed ? "done" as const : "not_started" as const }
			: {}),
		...(item.children
			? { children: updatePlanItems(item.children, itemId, completed) }
			: {}),
	}));
}

function applyActionToNodes(nodes: readonly UiDocumentNode[], action: UiAction): UiDocumentNode[] {
	return nodes.map((node) => {
		if (action.type === "complete-goal-step" && node.type === "goal" && node.id === action.nodeId) {
			const steps = node.steps.map((step) => step.id === action.stepId
				? { ...step, status: "done" as const }
				: step);
			return {
				...node,
				steps,
				status: steps.every((step) => step.status === "done") ? "completed" as const : node.status,
			};
		}
		if (action.type === "complete-plan-item" && node.type === "study-plan" && node.id === action.nodeId && node.items) {
			return { ...node, items: updatePlanItems(node.items, action.itemId, action.completed) };
		}
		if (action.type === "update-notes" && node.type === "notes" && node.id === action.nodeId) {
			return { ...node, value: action.value };
		}
		if (action.type === "complete-task-item" && node.type === "task" && node.id === action.nodeId && node.items) {
			return {
				...node,
				items: node.items.map((item) => item.id === action.itemId
					? { ...item, status: action.completed ? "done" as const : "not_started" as const, ...(action.note ? { note: action.note } : {}) }
					: item),
			};
		}
		return node;
	});
}

function completedDocument(source: UiDocument, action: UiAction, now: string): UiDocument {
	const document: UiDocument = {
		...source,
		revision: source.revision + 1,
		lifecycle: action.type === "retry" ? "ready" : source.lifecycle,
		nodes: applyActionToNodes(source.nodes, action),
		// Preserve document order when an authored timestamp is ahead of this device.
		updatedAt: compareContractTimestamps(now, source.updatedAt) < 0 ? source.updatedAt : now,
	};
	if (!validateUiDocument(document)) throw new Error("The OpenUI action produced an invalid document.");
	return document;
}

/**
 * Web's durable exactly-once boundary. The resulting document and completed
 * receipt are serialized into one localStorage value and committed with one
 * setItem call before any success UI or host learner turn is emitted.
 */
export function dispatchSharedUiAction(
	storage: Pick<StorageLike, "getItem" | "setItem">,
	sourceDocument: UiDocument,
	intent: SharedUiActionIntent,
	now = new Date().toISOString(),
	delivery?: { sessionId: string; humanFriendlyMessage: string },
): SharedUiActionDispatch {
	const action = createSharedUiAction(sourceDocument, intent);
	const state = loadSharedUiActionState(storage, sourceDocument);
	const currentDocument = state.document;
	const existing = receiptForUiAction(state.journal, action);
	if (existing) {
		if (!existing.result || existing.state !== "completed" || !existing.result.resultingDocument) {
			throw new Error("This OpenUI action has an incomplete durable receipt.");
		}
		return {
			action,
			sourceDocument: currentDocument,
			result: structuredClone(existing.result),
			receipt: structuredClone(existing),
			document: structuredClone(existing.result.resultingDocument),
			journal: structuredClone(state.journal),
			deliveries: structuredClone(state.deliveries),
			replayed: true,
		};
	}
	if (!validateUiActionAgainstDocument(action, currentDocument)) {
		throw new Error("This OpenUI action no longer applies to the current document revision.");
	}

	const resultingDocument = completedDocument(currentDocument, action, now);
	const result = completedResult(action, resultingDocument);
	if (!validateUiActionResult(result)) throw new Error("The OpenUI completion result is invalid.");
	const receipt: UiActionReceipt = {
		schemaVersion: UI_CONTRACT_VERSION,
		action,
		actionFingerprint: canonicalUiAction(action),
		state: "completed",
		createdAt: now,
		updatedAt: now,
		result,
	};
	const journal: UiActionJournal = {
		...state.journal,
		receipts: [...state.journal.receipts, receipt],
	};
	if (!validateUiActionJournal(journal)) throw new Error("The OpenUI action journal is invalid or full.");
	const next: StoredSharedUiActionState = {
		version: 1,
		document: resultingDocument,
		journal,
		deliveries: delivery
			? [...state.deliveries, {
				id: `${action.documentId}-${action.idempotencyKey}`,
				sessionId: delivery.sessionId,
				humanFriendlyMessage: delivery.humanFriendlyMessage,
				sourceDocument: structuredClone(currentDocument),
				state: "pending",
				createdAt: now,
			}]
			: state.deliveries,
	};
	writeLessonEntry(storage, sharedUiActionStateKey(sourceDocument.id), packSharedUiActionState(next));
	return {
		action: structuredClone(action),
		sourceDocument: structuredClone(currentDocument),
		result: structuredClone(result),
		receipt: structuredClone(receipt),
		document: structuredClone(resultingDocument),
		journal: structuredClone(journal),
		deliveries: structuredClone(next.deliveries),
		replayed: false,
	};
}

export function acknowledgeSharedUiActionDelivery(
	storage: Pick<StorageLike, "getItem" | "setItem">,
	sourceDocument: UiDocument,
	deliveryId: string,
	now = new Date().toISOString(),
): boolean {
	const state = loadSharedUiActionState(storage, sourceDocument);
	const index = state.deliveries.findIndex((delivery) => delivery.id === deliveryId);
	if (index < 0 || state.deliveries[index]?.state === "acknowledged") return false;
	const deliveries = state.deliveries.map((delivery, deliveryIndex) => deliveryIndex === index
		? { ...delivery, state: "acknowledged" as const, acknowledgedAt: now }
		: delivery);
	writeLessonEntry(storage, sharedUiActionStateKey(sourceDocument.id), packSharedUiActionState({ ...state, deliveries }));
	return true;
}

const SIMULATION_STATE_PREFIX = "keating:openui-simulation:v1:";

/** What a learner left a simulation at. Readouts are derived, so they are never stored. */
export interface SimulationInteractionState {
	values: Record<string, number>;
	parameterId?: string;
	readoutId?: string;
}

interface StoredSimulationInteractionState extends SimulationInteractionState {
	version: 1;
	/** The authored model the values belong to; a re-authored node starts fresh. */
	signature: string;
}

/** Keyed like other OpenUI component state: document id plus node id, independent of revision. */
export function simulationStateKey(documentId: string, nodeId: string): string {
	return `${SIMULATION_STATE_PREFIX}${encodeURIComponent(documentId)}:${encodeURIComponent(nodeId)}`;
}

export function simulationNodeSignature(node: UiSimulationNode): string {
	return hashText(stableJson({ parameters: node.parameters, readouts: node.readouts }));
}

export function simulationDefaultValues(node: UiSimulationNode): Record<string, number> {
	return Object.fromEntries(node.parameters.map((parameter) => [parameter.id, parameter.value]));
}

/**
 * The graph a simulation opens on, before the learner chooses anything.
 *
 * The output is the readout the author emphasised, else the first one. The
 * input is the first authored parameter that output actually depends on, so the
 * parameter an author lists first is the one the learner is shown varying; a
 * later assumption the same expression happens to mention never displaces it.
 * An output no parameter reaches falls back to the first parameter.
 */
export function simulationDefaultView(node: UiSimulationNode): { parameterId?: string; readoutId?: string } {
	const parameterIds = node.parameters.map((parameter) => parameter.id);
	const usable = node.readouts.filter((item) => parseSimulationExpression(item.expr, parameterIds).ok);
	const readout = usable.find((item) => item.emphasis) ?? usable[0] ?? node.readouts.find((item) => item.emphasis) ?? node.readouts[0];
	const parsed = readout ? parseSimulationExpression(readout.expr, parameterIds) : undefined;
	const depends = parsed?.ok ? parsed.parameters : [];
	const parameterId = parameterIds.find((id) => depends.includes(id)) ?? parameterIds[0];
	return { ...(parameterId ? { parameterId } : {}), ...(readout ? { readoutId: readout.id } : {}) };
}

/**
 * Restore exactly what the learner left. Anything unreadable, foreign to this
 * node, or out of the authored range falls back to the authored default for
 * that field; this never throws.
 */
export function loadSimulationState(
	storage: Pick<StorageLike, "getItem"> | null,
	documentId: string,
	node: UiSimulationNode,
): SimulationInteractionState {
	const values = simulationDefaultValues(node);
	if (!storage) return { values };
	try {
		const raw = storage.getItem(simulationStateKey(documentId, node.id));
		if (!raw) return { values };
		const parsed: unknown = JSON.parse(raw);
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { values };
		const stored = parsed as Partial<StoredSimulationInteractionState>;
		if (stored.version !== 1 || stored.signature !== simulationNodeSignature(node)) return { values };
		const storedValues = stored.values && typeof stored.values === "object" && !Array.isArray(stored.values)
			? stored.values as Record<string, unknown>
			: {};
		for (const parameter of node.parameters) {
			const value = storedValues[parameter.id];
			if (typeof value === "number" && Number.isFinite(value) && value >= parameter.min && value <= parameter.max) {
				values[parameter.id] = value;
			}
		}
		return {
			values,
			...(typeof stored.parameterId === "string" && node.parameters.some((parameter) => parameter.id === stored.parameterId)
				? { parameterId: stored.parameterId }
				: {}),
			...(typeof stored.readoutId === "string" && node.readouts.some((readout) => readout.id === stored.readoutId)
				? { readoutId: stored.readoutId }
				: {}),
		};
	} catch {
		return { values };
	}
}

export function saveSimulationState(
	storage: Pick<StorageLike, "setItem"> | null,
	documentId: string,
	node: UiSimulationNode,
	state: SimulationInteractionState,
): boolean {
	if (!storage) return false;
	const payload: StoredSimulationInteractionState = {
		version: 1,
		signature: simulationNodeSignature(node),
		values: Object.fromEntries(node.parameters.map((parameter) => [parameter.id, state.values[parameter.id] ?? parameter.value])),
		...(state.parameterId ? { parameterId: state.parameterId } : {}),
		...(state.readoutId ? { readoutId: state.readoutId } : {}),
	};
	try {
		storage.setItem(simulationStateKey(documentId, node.id), JSON.stringify(payload));
		return true;
	} catch {
		return false;
	}
}

export type SimulationShareIntent = Extract<SharedUiActionIntent, { type: "share-simulation" }>;

/** The explicit share: every authored parameter and readout, in authored order, with what changed. */
export function simulationShareIntent(node: UiSimulationNode, state: SimulationInteractionState): SimulationShareIntent {
	const values = Object.fromEntries(node.parameters.map((parameter) => {
		const value = state.values[parameter.id];
		return [parameter.id, typeof value === "number" && Number.isFinite(value)
			? Math.max(parameter.min, Math.min(parameter.max, value))
			: parameter.value];
	}));
	const parameterIds = node.parameters.map((parameter) => parameter.id);
	return {
		type: "share-simulation",
		nodeId: node.id,
		parameters: node.parameters.map((parameter) => ({ parameterId: parameter.id, value: values[parameter.id]! })),
		readouts: node.readouts.map((readout) => {
			const parsed = parseSimulationExpression(readout.expr, parameterIds);
			return { readoutId: readout.id, value: parsed.ok ? evaluateSimulationExpression(parsed.node, values) ?? null : null };
		}),
		changedParameterIds: node.parameters.filter((parameter) => values[parameter.id] !== parameter.value).map((parameter) => parameter.id),
		...(state.parameterId && parameterIds.includes(state.parameterId) ? { selectedParameterId: state.parameterId } : {}),
		...(state.readoutId && node.readouts.some((readout) => readout.id === state.readoutId) ? { selectedReadoutId: state.readoutId } : {}),
	};
}

/** True when the learner's current settings are exactly what an earlier share reported. */
export function simulationShareMatches(
	shared: Pick<SimulationShareIntent, "parameters"> | undefined,
	node: UiSimulationNode,
	state: SimulationInteractionState,
): boolean {
	if (!shared) return false;
	const current = simulationShareIntent(node, state).parameters;
	return shared.parameters.length === current.length
		&& shared.parameters.every((item, index) => item.parameterId === current[index]?.parameterId && item.value === current[index]?.value);
}
