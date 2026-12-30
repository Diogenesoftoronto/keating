import { keatingStorage, sessions, storageBackendKind } from "../hooks/keating-storage";
import type { SessionMetadata } from "../types/session";
import { getAppStorage } from "./app-storage";
import { StorageConversationEventStore } from "./event-store/storage-adapter";
import { deleteCheckpoint, dropHelperCheckpoints } from "./flue/persistence";
import { claimChecksKey, clearClaimCheckCache } from "./judgement/claim-citation-store";
import { forgetWebMemories, webMemorySessions } from "./judgement/memory-admission";
import { constraintActionsKey } from "./learning-intelligence/outlook";
import { forgetLearningPassages, learningEvidenceKey, learningReferencesKey } from "./learning-intelligence/references";
import { removeLessonEntries } from "./lesson-shelf";
import { manipulativeStateKey } from "./openui/manipulative-state";
import { sharedUiActionEntryOwner, simulationStateKey } from "./openui/shared-actions";
import { openUISourceStateKey } from "./openui/source-state";
import { planHistoryKey } from "./plan-revision-history";
import { sessionWorkspaceKey } from "./session-workspace";
import { CHAT_SYNC_STATE_PREFIX } from "./sync/chat-sync-local";
import type { ChatSyncState } from "./sync/chat-sync-state";
import { forgetSessionTopics, sessionsWithTopic } from "./topic-shift-hook";

/** Entries of the small store that belong to one chat. */
const CHAT_KEYS = [learningEvidenceKey, learningReferencesKey, constraintActionsKey, claimChecksKey, sessionWorkspaceKey];
/** What is still to be cleared: chats whose cleanup failed, and whether older deletions were gone through. */
const LEDGER = "keating:deleted-chats:v1";
interface Ledger { olderCleared: boolean; pending: string[] }

function readLedger(): Ledger {
	try {
		const saved = JSON.parse(window.localStorage.getItem(LEDGER) ?? "null") as Partial<Ledger> | null;
		return { olderCleared: saved?.olderCleared === true, pending: Array.isArray(saved?.pending) ? saved.pending.filter((id) => typeof id === "string") : [] };
	} catch { return { olderCleared: false, pending: [] }; }
}

function writeLedger(change: (ledger: Ledger) => Ledger): void {
	try { window.localStorage.setItem(LEDGER, JSON.stringify(change(readLedger()))); } catch { /* The next page load tries again. */ }
}

/** A second reply kept for comparison is a whole copy of its chat, and shows up nowhere without it. */
export function hiddenCopiesOf(metadata: readonly SessionMetadata[], isGone: (id: string) => boolean): string[] {
	return metadata.filter((chat) => chat.generatedAlternative && chat.hiddenAlternative && chat.parentSessionId && isGone(chat.parentSessionId)).map((chat) => chat.id);
}

/**
 * Removes what replay, review, recall, extraction and lessons kept from chats that no longer exist, whether they were
 * deleted here or on another device. The learner's own record (answers, reviews, goals, plans, assignments) is separate and stays.
 *
 * The chats are already deleted, so unavailable auxiliary storage must not turn that into a user-visible failure.
 * What could not be cleared is tried again the next time Keating opens.
 */
export async function clearDeletedChats(ids: readonly string[]): Promise<void> {
	if (!ids.length) return;
	const gone = new Set(ids);
	let complete = true;
	const step = async (run: () => unknown) => { try { await run(); } catch { complete = false; } };
	for (const id of gone) {
		await step(() => deleteCheckpoint(id));
		await step(() => new StorageConversationEventStore(window.localStorage).clearSession(id));
		await step(() => forgetLearningPassages(id, window.localStorage));
		await step(() => { for (const key of CHAT_KEYS) window.localStorage.removeItem(key(id)); });
	}
	await step(() => forgetSessionTopics(gone));
	await step(() => keatingStorage.deleteSessionJudgements(gone));
	await step(() => forgetWebMemories(ids));
	await step(async () => {
		clearClaimCheckCache();
		const lessons = await keatingStorage.deleteSessionPresentations(gone);
		const own = new Set((await keatingStorage.getOpenUiPresentations()).map((record) => record.documentId));
		const chatKeys = new Set(ids.flatMap((id) => CHAT_KEYS.map((key) => key(id))));
		await removeLessonEntries((key, value) => {
			if (chatKeys.has(key)) return true;
			const owner = sharedUiActionEntryOwner(key, value);
			if (!owner || own.has(owner.documentId) || !(lessons.has(owner.documentId) || owner.sessionIds.some((id) => gone.has(id)))) return false;
			lessons.add(owner.documentId);
			return true;
		});
		for (const documentId of lessons) removeLessonState(documentId);
		await removeLessonEntries((key) => [...lessons].some((documentId) => key === planHistoryKey(documentId)));
	});
	writeLedger((ledger) => ({ ...ledger, pending: [...ledger.pending.filter((id) => !gone.has(id)), ...(complete ? [] : gone)] }));
}

/** The same for chats that a sync took off this device. The other device may not have known about their hidden copies. */
export async function clearChatsDeletedElsewhere(ids: readonly string[]): Promise<void> {
	if (!ids.length) return;
	const copies = hiddenCopiesOf(await sessions.getAllMetadata().catch(() => []) as SessionMetadata[], (id) => ids.includes(id));
	for (const id of copies) await sessions.deleteSession(id).catch(() => {});
	await clearDeletedChats([...ids, ...copies]);
}

function removeLessonState(documentId: string): void {
	const small = window.localStorage;
	const prefixes = [simulationStateKey(documentId, ""), manipulativeStateKey(documentId, "")];
	for (const key of Array.from({ length: small.length }, (_, index) => small.key(index) ?? "")) {
		if (key === openUISourceStateKey(documentId) || prefixes.some((prefix) => key.startsWith(prefix))) small.removeItem(key);
	}
}

/**
 * Deletions up to version 4.2.28 left text of the chat behind. This goes through it once, and through every cleanup that
 * failed since. Only a store that names the chat of each entry is touched, and only when that chat is not here.
 */
export async function finishDeletedChats(): Promise<void> {
	const ledger = readLedger();
	if (ledger.olderCleared && !ledger.pending.length) return;
	const metadata = await sessions.getAllMetadata() as SessionMetadata[];
	const here = new Set([...await sessions.list(), ...metadata.map((chat) => chat.id)]);
	// The desktop app may answer before its chats have arrived.
	if (!here.size && storageBackendKind === "p2p") return;
	const forget = async (ids: Iterable<string>) => {
		await clearDeletedChats([...ids].filter((id) => !here.has(id)));
		// A chat that came back, from a file for example, is no longer waiting to be cleared.
		writeLedger((current) => ({ ...current, pending: current.pending.filter((id) => !here.has(id)) }));
	};
	if (ledger.olderCleared) return forget(ledger.pending);

	const copies = hiddenCopiesOf(metadata, (id) => !here.has(id));
	for (const id of copies) { await sessions.deleteSession(id); here.delete(id); }
	const small = window.localStorage;
	const keys = Array.from({ length: small.length }, (_, index) => small.key(index) ?? "");
	const named = CHAT_KEYS.flatMap((key) => keys.filter((name) => name.startsWith(key(""))).map((name) => name.slice(key("").length)));
	const synced = await Promise.all((await getAppStorage().settings.list()).filter((key) => key.startsWith(CHAT_SYNC_STATE_PREFIX))
		.map((key) => getAppStorage().settings.get<ChatSyncState>(key)));
	const traces = new Set([...ledger.pending, ...synced.flatMap((state) => state?.entries.filter((entry) => entry.session === null).map((entry) => entry.id) ?? []), ...copies, ...named, ...sessionsWithTopic(), ...new StorageConversationEventStore(small).listSessionIds(),
		...await webMemorySessions(), ...await keatingStorage.sessionsWithTraces()]);
	// Read again: a chat may have been started while the rest was read.
	for (const id of await sessions.list()) here.add(id);
	await forget(traces);
	await dropHelperCheckpoints();
	writeLedger((current) => ({ ...current, olderCleared: true }));
}
