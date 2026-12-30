import {
	createContext,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
	type ReactNode,
} from "react";
import type { UiAction, UiDocument } from "@keating/learner-contracts";
import { KeatingGlyph } from "../../design-system/glyphs";
import { css } from "../../../styled-system/css";
import type { StorageLike as EventStoreStorage } from "../event-store";
import { type OpenUISourceFailureKind, tryCompileOpenUISourceToSharedDocument } from "./shared-bridge";
import type {
	KeatingOpenUIAction,
	OpenUIDocumentMetadata,
} from "./types";
import { SharedUiDocumentRenderer } from "./shared-renderer";
import {
	acknowledgeSharedUiActionDelivery,
	dispatchSharedUiAction,
	loadSharedUiActionState,
	type SharedUiActionDelivery,
	type SharedUiActionIntent,
} from "./shared-actions";
import { PLAN_REVISED_EVENT, type PlanRevisedDetail } from "../plan-revisions";
import {
	chatAnswerLink,
	findLinked,
	learnerMessageIdOf,
	receiptIdOf,
	registerChatAnswerCard,
	rememberChatAnswer,
	revealLinked,
	useChatAnswerLinks,
	type ChatAnswerLink,
} from "./chat-answer";
import {
	loadOpenUISourceState,
	migrateOpenUISourceStateToSharedDocument,
	openUISourceStateKey,
	saveOpenUISourceState,
} from "./source-state";

type StorageLike = Pick<EventStoreStorage, "getItem" | "setItem">;

export type KeatingOpenUIActionHandler = (
	action: KeatingOpenUIAction,
) => boolean | void | Promise<boolean | void>;

const OpenUIActionContext = createContext<KeatingOpenUIActionHandler | null>(null);

export function KeatingOpenUIActionProvider({
	onAction,
	children,
}: {
	onAction: KeatingOpenUIActionHandler;
	children: ReactNode;
}) {
	return <OpenUIActionContext.Provider value={onAction}>{children}</OpenUIActionContext.Provider>;
}

export function openUIStateKey(documentId: string): string {
	return openUISourceStateKey(documentId);
}

export function loadOpenUIState(
	storage: StorageLike | null,
	metadata: OpenUIDocumentMetadata,
	source = "",
): Record<string, unknown> {
	return loadOpenUISourceState(storage, metadata, source)?.state ?? {};
}

export function saveOpenUIState(
	storage: StorageLike | null,
	metadata: OpenUIDocumentMetadata,
	state: Record<string, unknown>,
	source = "",
): boolean {
	return saveOpenUISourceState(storage, metadata, source, state);
}

function browserStorage(): StorageLike | null {
	if (typeof window === "undefined") return null;
	try {
		return window.localStorage;
	} catch {
		return null;
	}
}

function memoryStorage(): StorageLike {
	const values = new Map<string, string>();
	return {
		getItem: (key) => values.get(key) ?? null,
		setItem: (key, value) => {
			values.set(key, value);
		},
	};
}

export function KeatingOpenUIRenderer({
	program,
	source,
	document,
	metadata,
	isStreaming = false,
	sourceComplete = !isStreaming,
	autoRepair = true,
	developerMode = false,
}: {
	program?: string;
	/** Full inert source, including any uncommitted streaming tail. */
	source?: string;
	document?: UiDocument;
	metadata: OpenUIDocumentMetadata;
	isStreaming?: boolean;
	/** True only after the source fence closes; partial source remains inert. */
	sourceComplete?: boolean;
	/** Only ask for a new model turn when the reply finished normally. */
	autoRepair?: boolean;
	/** Include compiler diagnostics and preserved source for development. */
	developerMode?: boolean;
}) {
	const hostAction = useContext(OpenUIActionContext);
	const storage = useMemo(browserStorage, []);

	return (
		<div
			data-openui-document={metadata.id}
			data-openui-lifecycle={metadata.lifecycle}
			data-openui-revision={metadata.revision}
			aria-busy={isStreaming}
		>
			{isStreaming ? (
				<div className={css({ marginBottom: "0.375rem", display: "flex", alignItems: "center", gap: "0.375rem", fontSize: "0.6875rem", color: "var(--muted-foreground)" })} role="status">
					<KeatingGlyph name="spin" size={12} className="k-glyph-working" />
					Building interaction
				</div>
			) : null}
			{document ? <DurableSharedUiDocument key={`${document.id}:${document.revision}`} document={document} metadata={metadata} storage={storage} hostAction={hostAction} /> : program && sourceComplete && !isStreaming ? (
				<CompletedOpenUISource
					key={`${metadata.id}:${metadata.revision}`}
					program={program}
					autoRepair={autoRepair}
					metadata={metadata}
					storage={storage}
					hostAction={hostAction}
					developerMode={developerMode}
				/>
			) : program || source ? (
				isStreaming ? <InertOpenUISourceRecovery source={source ?? program ?? ""} state="incomplete" developerMode={developerMode} /> : <CompletedOpenUISource
					key={`${metadata.id}:${metadata.revision}:incomplete`}
					program={source ?? program ?? ""}
					autoRepair={autoRepair}
					metadata={metadata}
					storage={storage}
					hostAction={hostAction}
					developerMode={developerMode}
					sourceComplete={false}
				/>
			) : null}
		</div>
	);
}

/**
 * A component that fails to compile is the model's mistake, not the learner's,
 * so Keating asks the model to fix it rather than showing the learner a stack
 * of broken source. The chain is capped: three consecutive failures anywhere in
 * the session stop the automatic path and hand the learner a manual button, so
 * a model that cannot produce a valid component can never loop forever.
 *
 * Each regeneration arrives as a fresh document with a fresh id, so the cap is
 * a running count of consecutive failures rather than a per-document one, and
 * any successful compile clears it. `attempted` keeps a remount or re-render of
 * the same failed document from dispatching twice.
 */
const MAX_COMPILE_RECOVERY_ATTEMPTS = 3;
const compileRecovery = { consecutiveFailures: 0, attempted: new Set<string>(), loaded: false };

/**
 * Document ids are stable across reloads, so the record of which broken
 * components already asked for a repair must be too. In memory only, every
 * reload re-sent a regeneration request for each broken component still in
 * the chat; when that turn was withheld the component was never replaced and
 * the request repeated on every visit.
 */
const ATTEMPTED_KEY = "keating:openui-compile-recovery:v1";
const MAX_REMEMBERED_ATTEMPTS = 500;
function attemptedStorage(): Pick<Storage, "getItem" | "setItem"> | null {
	try { return typeof localStorage === "undefined" ? null : localStorage; } catch { return null; }
}
function loadAttempted(): Set<string> {
	if (!compileRecovery.loaded) {
		compileRecovery.loaded = true;
		try {
			const saved: unknown = JSON.parse(attemptedStorage()?.getItem(ATTEMPTED_KEY) ?? "[]");
			if (Array.isArray(saved)) for (const id of saved) if (typeof id === "string") compileRecovery.attempted.add(id);
		} catch { /* A corrupt record only allows one more automatic repair. */ }
	}
	return compileRecovery.attempted;
}
function rememberAttempted(documentId: string): void {
	const attempted = loadAttempted();
	attempted.add(documentId);
	try { attemptedStorage()?.setItem(ATTEMPTED_KEY, JSON.stringify([...attempted].slice(-MAX_REMEMBERED_ATTEMPTS))); }
	catch { /* This page still remembers it. */ }
}

/** Safety rejections are never retried: re-asking is pressure to bypass them. */
function recoverableFailure(kind: OpenUISourceFailureKind): boolean {
	return kind === "invalid" || kind === "unsupported";
}

/** Claim one automatic repair without allowing remounts to repeat it. */
export function __claimOpenUICompileRecovery(documentId: string, kind: OpenUISourceFailureKind): number | null {
	if (!recoverableFailure(kind) || loadAttempted().has(documentId)) return null;
	if (compileRecovery.consecutiveFailures >= MAX_COMPILE_RECOVERY_ATTEMPTS) return null;
	rememberAttempted(documentId);
	compileRecovery.consecutiveFailures += 1;
	return compileRecovery.consecutiveFailures;
}

/** Test seam. `reload` simulates a fresh page that keeps the persisted record; the default also forgets it. */
export function __resetOpenUICompileRecovery(options: { reload?: boolean } = {}): void {
	compileRecovery.consecutiveFailures = 0;
	compileRecovery.attempted.clear();
	compileRecovery.loaded = false;
	if (!options.reload) { try { attemptedStorage()?.setItem(ATTEMPTED_KEY, "[]"); } catch { /* Nothing persisted. */ } }
}

function CompletedOpenUISource({
	sourceComplete = true,
	autoRepair,
	developerMode,
	program,
	metadata,
	storage,
	hostAction,
}: {
	program: string;
	metadata: OpenUIDocumentMetadata;
	storage: StorageLike | null;
	hostAction: KeatingOpenUIActionHandler | null;
	developerMode: boolean;
	autoRepair: boolean;
	sourceComplete?: boolean;
}) {
	const [prepared] = useState<{ document: UiDocument; error?: undefined; kind?: undefined } | { document?: undefined; error: string; kind: OpenUISourceFailureKind }>(() => {
		if (!sourceComplete) return { error: "The response ended before the OpenUI source fence closed.", kind: "invalid" };
		const compiled = tryCompileOpenUISourceToSharedDocument(program, {
			documentId: metadata.id,
			revision: metadata.revision,
			retention: metadata.lifecycle,
		});
		if (!compiled.ok) return { error: compiled.message, kind: compiled.kind };
		try {
			const migrated = migrateOpenUISourceStateToSharedDocument(
				storage,
				metadata,
				program,
				compiled.document,
			);
			return { document: migrated.document };
		} catch (cause) {
			return {
				error: cause instanceof Error
					? cause.message
					: "The completed OpenUI source could not be migrated safely.",
				kind: "invalid",
			};
		}
	});
	const failure = prepared.error;
	const kind = prepared.kind;
	const [attempt, setAttempt] = useState(0);
	const [exhausted, setExhausted] = useState(false);

	const requestRegeneration = useCallback((manual: boolean) => {
		if (!hostAction || !failure || !kind) return false;
		if (manual) {
			compileRecovery.consecutiveFailures = 0;
			compileRecovery.attempted.delete(metadata.id);
		}
		const next = __claimOpenUICompileRecovery(metadata.id, kind);
		if (next === null) {
			setExhausted(true);
			return false;
		}
		setAttempt(next);
		void Promise.resolve().then(() => hostAction({
			kind: "legacy",
			type: "regenerate-interaction",
			humanFriendlyMessage: "This interaction could not be built and needs regenerating",
			params: {
				interaction: "regenerate",
				reason: failure,
				failureKind: kind,
				attempt: next,
				maxAttempts: MAX_COMPILE_RECOVERY_ATTEMPTS,
				// The broken source stays in the tutor's own earlier message. Copying
				// it into the learner turn could push the review request past its
				// size limit, so the repair turn itself was withheld.
			},
			document: metadata,
		})).then((accepted) => { if (accepted === false) setExhausted(true); }).catch(() => setExhausted(true));
		return true;
	}, [failure, hostAction, kind, metadata]);

	useEffect(() => {
		if (!autoRepair || !failure || !kind || loadAttempted().has(metadata.id)) return;
		if (!requestRegeneration(false)) setExhausted(true);
	}, [autoRepair, failure, kind, metadata.id, requestRegeneration]);

	useEffect(() => {
		if (prepared.document) compileRecovery.consecutiveFailures = 0;
	}, [prepared.document]);

	if (prepared.document) {
		return <DurableSharedUiDocument
			document={prepared.document}
			metadata={metadata}
			storage={storage}
			hostAction={hostAction}
		/>;
	}
	if (!developerMode) return null;
	const rebuilding = attempt > 0 && !exhausted;
	return <InertOpenUISourceRecovery
		source={program}
		developerMode={developerMode}
		state={rebuilding ? "rebuilding" : "rejected"}
		error={prepared.error}
		attempt={attempt}
		{...(hostAction && !rebuilding ? { onRetry: () => requestRegeneration(true) } : {})}
	/>;
}

function InertOpenUISourceRecovery({
	developerMode = false,
	source,
	state,
	error,
	attempt,
	onRetry,
}: {
	source: string;
	state: "incomplete" | "rejected" | "rebuilding";
	developerMode?: boolean;
	error?: string;
	attempt?: number;
	onRetry?: () => void;
}) {
	const tone = state === "rejected" ? "var(--destructive)" : "var(--muted-foreground)";
	return <section
		data-openui-source-recovery={state}
		className={css({ marginBlock: "0.75rem", overflow: "hidden", borderRadius: "0.5rem", border: "1px solid var(--border)", background: "var(--muted)" })}
	>
		<div className={css({ display: "flex", alignItems: "flex-start", gap: "0.5rem", padding: "0.75rem", fontSize: "0.75rem", color: tone })} role={state === "rejected" ? "alert" : "status"}>
			{state === "rebuilding"
				? <KeatingGlyph name="spin" size={15} className={`k-glyph-working ${css({ marginTop: "0.0625rem", flexShrink: 0 })}`} />
				: <KeatingGlyph name="alert" size={15} className={css({ marginTop: "0.0625rem", flexShrink: 0 })} />}
			<div className={css({ display: "grid", gap: "0.5rem" })}>
				<span>{state === "incomplete"
					? "This activity is still being prepared. You can keep reading the lesson while it finishes."
					: state === "rebuilding"
						? `Rebuilding this interaction${attempt && attempt > 1 ? ` (attempt ${attempt} of ${MAX_COMPILE_RECOVERY_ATTEMPTS})` : ""}…`
						: "This activity could not be displayed. You can ask Keating to rebuild it or explain it in the chat."}</span>
				{onRetry ? <div>
					<button
						type="button"
						className={css({ minHeight: "2.25rem", cursor: "pointer", borderRadius: "0.375rem", border: "1px solid var(--border)", background: "var(--background)", paddingInline: "0.625rem", fontSize: "0.75rem", fontWeight: 650, color: "var(--foreground)", _hover: { background: "var(--muted)" }, _focusVisible: { outline: "2px solid var(--ring)", outlineOffset: "2px" } })}
						onClick={onRetry}
					>
						Ask Keating to rebuild it
					</button>
				</div> : null}
			</div>
		</div>
		{!developerMode ? null : <details className={css({ borderTop: "1px solid var(--border)" })}>
			<summary className={css({ cursor: "pointer", padding: "0.5rem 0.75rem", fontSize: "0.6875rem", color: "var(--muted-foreground)" })}>Development details</summary>
			{error ? <p>{error}</p> : null}
			<pre className={css({ margin: 0, maxHeight: "18rem", overflow: "auto", borderTop: "1px solid var(--border)", padding: "0.75rem", whiteSpace: "pre-wrap", overflowWrap: "anywhere", fontFamily: "mono", fontSize: "0.6875rem", color: "var(--muted-foreground)" })}>{source}</pre>
		</details>}
	</section>;
}

export const __test_InertOpenUISourceRecovery = InertOpenUISourceRecovery;

function canonicalActionParams(action: UiAction): Record<string, unknown> {
	const {
		schemaVersion: _schemaVersion,
		documentId: _documentId,
		documentRevision: _documentRevision,
		idempotencyKey: _idempotencyKey,
		...params
	} = action;
	return params;
}

function DurableSharedUiDocument({
	document,
	metadata,
	storage,
	hostAction,
}: {
	document: UiDocument;
	metadata: OpenUIDocumentMetadata;
	storage: StorageLike | null;
	hostAction: KeatingOpenUIActionHandler | null;
}) {
	const transientStorage = useMemo(memoryStorage, []);
	const actionStorage = metadata.lifecycle === "ephemeral" ? transientStorage : storage;
	const [state, setState] = useState(() => loadSharedUiActionState(
		metadata.lifecycle === "ephemeral" ? null : storage,
		document,
		metadata.legacyIds,
		metadata.sessionId,
	));
	const [actionError, setActionError] = useState<string | null>(null);
	const deliveriesInFlight = useRef(new Set<string>());

	// Tutor revisions and accepted proposals rewrite the stored plan outside this card.
	useEffect(() => {
		if (!actionStorage || typeof window === "undefined") return;
		const reload = (event: Event) => {
			if ((event as CustomEvent<PlanRevisedDetail>).detail?.documentId !== document.id) return;
			setState(loadSharedUiActionState(actionStorage, document, metadata.legacyIds, metadata.sessionId));
		};
		window.addEventListener(PLAN_REVISED_EVENT, reload);
		return () => window.removeEventListener(PLAN_REVISED_EVENT, reload);
	}, [actionStorage, document, metadata.legacyIds]);

	const emitDelivery = useCallback(async (delivery: SharedUiActionDelivery) => {
		if (!hostAction || !actionStorage || delivery.state !== "pending") return;
		if (metadata.sessionId && delivery.sessionId !== metadata.sessionId) return;
		if (deliveriesInFlight.current.has(delivery.id)) return;
		const receipt = state.journal.receipts.find((candidate) =>
			`${candidate.action.documentId}-${candidate.action.idempotencyKey}` === delivery.id);
		if (!receipt) return;
		deliveriesInFlight.current.add(delivery.id);
		try {
			const accepted = await hostAction({
				kind: "canonical",
				type: receipt.action.type,
				humanFriendlyMessage: delivery.humanFriendlyMessage,
				...(chatAnswerLink(delivery.id) ? { origin: "chat" as const } : {}),
				params: canonicalActionParams(receipt.action),
				document: {
					...metadata,
					id: delivery.sourceDocument.id,
					revision: delivery.sourceDocument.revision,
				},
				action: receipt.action,
				sourceDocument: delivery.sourceDocument,
				receipt,
			});
			if (accepted === true) {
				acknowledgeSharedUiActionDelivery(actionStorage, delivery.sourceDocument, delivery.id);
				setState(loadSharedUiActionState(actionStorage, document, metadata.legacyIds, metadata.sessionId));
				setActionError(null);
			}
		} catch (cause) {
			setActionError(cause instanceof Error
				? `This interaction is saved locally, but its learner record was not committed: ${cause.message} Reload or retry when ready.`
				: "This interaction is saved locally, but its learner record was not committed. Reload or retry when ready.");
		} finally {
			deliveriesInFlight.current.delete(delivery.id);
		}
	}, [actionStorage, document, hostAction, metadata, state.journal.receipts]);

	useEffect(() => {
		for (const delivery of state.deliveries) void emitDelivery(delivery);
	}, [emitDelivery, state.deliveries]);

	const handleSharedAction = useCallback((event: { intent: SharedUiActionIntent; humanFriendlyMessage: string }, chat?: Omit<ChatAnswerLink, "sessionId" | "documentId" | "at">) => {
		if (!actionStorage) {
			setActionError("This interaction could not be saved in this browser. Your entered work is still here; retry after enabling site storage.");
			return false;
		}
		try {
			const dispatched = dispatchSharedUiAction(
				actionStorage,
				state.document,
				event.intent,
				undefined,
				metadata.sessionId
					? { sessionId: metadata.sessionId, humanFriendlyMessage: event.humanFriendlyMessage }
					: undefined,
			);
			// Recorded before delivery so the learner message carries the chat origin.
			if (chat && metadata.sessionId && !dispatched.replayed) {
				rememberChatAnswer(receiptIdOf(dispatched), { ...chat, sessionId: metadata.sessionId, documentId: document.id, at: Date.now() });
			}
			setState({ version: 1, document: dispatched.document, journal: dispatched.journal, deliveries: dispatched.deliveries });
			setActionError(null);
			if (metadata.sessionId) {
				const delivery = dispatched.deliveries.find((candidate) => candidate.id === `${dispatched.action.documentId}-${dispatched.action.idempotencyKey}`);
				if (delivery) void emitDelivery(delivery);
			} else if (!dispatched.replayed) {
				hostAction?.({
					kind: "canonical",
					type: dispatched.action.type,
					humanFriendlyMessage: event.humanFriendlyMessage,
					params: canonicalActionParams(dispatched.action),
					document: {
						...metadata,
						id: dispatched.sourceDocument.id,
						revision: dispatched.sourceDocument.revision,
					},
					action: dispatched.action,
					sourceDocument: dispatched.sourceDocument,
					receipt: dispatched.receipt,
				});
			}
			return true;
		} catch (cause) {
			setActionError(cause instanceof Error
				? `This interaction was not saved: ${cause.message} Your entered work is still here; retry when ready.`
				: "This interaction was not saved. Your entered work is still here; retry when ready.");
			return false;
		}
	}, [actionStorage, emitDelivery, hostAction, metadata, state.document]);

	// A typed chat answer goes through this card's own action path.
	const live = useRef({ state, handleSharedAction });
	live.current = { state, handleSharedAction };
	useEffect(() => {
		if (!metadata.sessionId || !hostAction) return;
		return registerChatAnswerCard({
			sessionId: metadata.sessionId,
			documentId: document.id,
			current: () => ({ document: live.current.state.document, receipts: live.current.state.journal.receipts }),
			submit: (intent, humanFriendlyMessage, link) => live.current.handleSharedAction({ intent, humanFriendlyMessage }, link),
		});
	}, [document.id, hostAction, metadata.sessionId]);

	useChatAnswerLinks();
	const chatAnswers = state.journal.receipts.filter((receipt) => receipt.state === "completed" && chatAnswerLink(receiptIdOf(receipt)));
	// Remount once a chat answer lands so the card shows it as if entered there.
	const answeredKey = chatAnswers.map(receiptIdOf).join(" ");

	return <>
		<SharedUiDocumentRenderer
			key={answeredKey}
			document={state.document}
			receipts={state.journal.receipts}
			onAction={handleSharedAction}
		/>
		{chatAnswers.map((receipt) => {
			const receiptId = receiptIdOf(receipt);
			return <button key={receiptId} type="button" className="lesson-quiet chat-answer-link" data-chat-answer-link={receiptId}
				onClick={(event) => revealLinked(findLinked(event.currentTarget, `[data-learner-response-id="${learnerMessageIdOf(receiptId)}"]`))}>
				Answered in chat <KeatingGlyph name="down" size={12} />
			</button>;
		})}
		{actionError ? <div className={css({ marginBlock: "0.75rem", borderRadius: "0.5rem", background: "color-mix(in srgb, var(--destructive) 10%, transparent)", padding: "0.75rem", fontSize: "0.75rem", color: "var(--destructive)" })} role="alert">{actionError}</div> : null}
	</>;
}
