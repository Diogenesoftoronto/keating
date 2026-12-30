export interface FlueCheckpoint {
  bytes: Uint8Array;
  savedAt: number;
  interrupted: boolean;
  legacyMessages?: unknown[];
}
function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("keating-flue-runtime-v1", 1);
    request.onupgradeneeded = () =>
      request.result.createObjectStore("checkpoints");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
class DeletedChatError extends Error {}
const deletedChat = () => new DeletedChatError("This chat was deleted. Start a new conversation.");

async function inCheckpoints<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore, stop: (reason: Error) => void) => IDBRequest<T> | void): Promise<T | undefined> {
  const db = await database();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction("checkpoints", mode);
      let reason: Error | undefined;
      const request = run(tx.objectStore("checkpoints"), (error) => { reason = error; tx.abort(); });
      tx.oncomplete = () => resolve(request?.result);
      tx.onabort = () => reject(reason ?? tx.error ?? new Error("Checkpoint storage failed"));
    });
  } finally {
    db.close();
  }
}

type Stored = FlueCheckpoint & { deleted?: true };

export async function readCheckpoint(sessionId: string): Promise<FlueCheckpoint | undefined> {
  const saved = await inCheckpoints<Stored | undefined>("readonly", (store) => store.get(sessionId));
  if (saved?.deleted) throw deletedChat();
  return saved;
}

export async function writeCheckpoint(sessionId: string, checkpoint: FlueCheckpoint): Promise<void> {
  await inCheckpoints("readwrite", (store, stop) => {
    const current: IDBRequest<Stored | undefined> = store.get(sessionId);
    current.onsuccess = () => {
      if (current.result?.deleted) stop(deletedChat());
      else store.put(checkpoint, sessionId);
    };
  });
}

/**
 * The same for a turn that goes on without it. On a device with no room left the learner still gets their answer,
 * and the page says that the chat is not being saved. A deleted chat does not go on.
 */
export async function tryCheckpoint(sessionId: string, checkpoint: FlueCheckpoint): Promise<void> {
  try { await writeCheckpoint(sessionId, checkpoint); }
  catch (error) {
    if (error instanceof DeletedChatError) throw error;
    console.warn("Could not save where this chat stands:", error);
  }
}

/** Erase conversation bytes; the marker also prevents a running tab recreating them. */
export async function deleteCheckpoint(sessionId: string): Promise<void> {
  await inCheckpoints("readwrite", (store) => store.put({ deleted: true }, sessionId));
}

export async function chatWasDeleted(sessionId: string): Promise<boolean> {
  return (await inCheckpoints<Stored | undefined>("readonly", (store) => store.get(sessionId)))?.deleted === true;
}

const HELPER = "delegate-";
export const helperSessionId = () => `${HELPER}${crypto.randomUUID()}`;

/** Questions handed to a helper before they were cleared at once. A day is long enough for one still running in another tab. */
export async function dropHelperCheckpoints(before = Date.now() - 86_400_000): Promise<void> {
  await inCheckpoints("readwrite", (store) => {
    const request = store.openCursor(IDBKeyRange.bound(HELPER, `${HELPER}\uffff`));
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return;
      if ((cursor.value as Stored).savedAt < before) cursor.delete();
      cursor.continue();
    };
  });
}

/** For conversations that were never a chat, such as a question handed to a helper. */
export async function dropCheckpoint(sessionId: string): Promise<void> {
  await inCheckpoints("readwrite", (store) => store.delete(sessionId));
}

/** Chats that are here again, from a file or from another device, go on from their saved messages. */
export async function readmitChats(sessionIds: readonly string[]): Promise<void> {
  if (sessionIds.length) await inCheckpoints("readwrite", (store) => {
    for (const sessionId of sessionIds) {
      const current: IDBRequest<Stored | undefined> = store.get(sessionId);
      current.onsuccess = () => { if (current.result?.deleted) store.delete(sessionId); };
    }
  });
}
