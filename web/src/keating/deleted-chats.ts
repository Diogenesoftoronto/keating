import { keatingStorage } from "../hooks/keating-storage";
import { StorageConversationEventStore } from "./event-store/storage-adapter";
import { forgetWebMemories } from "./judgement/memory-admission";
import { forgetLearningPassages } from "./learning-intelligence/references";

/**
 * Removes what replay, review, recall and extraction kept from chats that no longer exist, whether they were deleted
 * here or on another device. The learner's own record (answers, reviews, goals) is separate and stays.
 *
 * The chats are already deleted, so unavailable auxiliary storage must not turn that into a user-visible failure.
 */
export async function clearDeletedChats(ids: readonly string[]): Promise<void> {
	for (const id of ids) {
		await Promise.resolve().then(() => keatingStorage.deleteSessionJudgements(id)).catch(() => {});
		try { new StorageConversationEventStore(window.localStorage).clearSession(id); } catch { /* See above. */ }
		try { forgetLearningPassages(id, window.localStorage); } catch { /* See above. */ }
	}
	await forgetWebMemories(ids).catch(() => {});
}
