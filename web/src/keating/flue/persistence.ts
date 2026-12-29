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
const deletedChat = () => new Error("This chat was deleted. Start a new conversation.");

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

/** Erase conversation bytes; the marker also prevents a running tab recreating them. */
export async function deleteCheckpoint(sessionId: string): Promise<void> {
  await inCheckpoints("readwrite", (store) => store.put({ deleted: true }, sessionId));
}

export async function chatWasDeleted(sessionId: string): Promise<boolean> {
  return (await inCheckpoints<Stored | undefined>("readonly", (store) => store.get(sessionId)))?.deleted === true;
}

/** A chat the learner brings back from a file goes on from its saved messages. */
export async function readmitChat(sessionId: string): Promise<void> {
  await inCheckpoints("readwrite", (store) => {
    const current: IDBRequest<Stored | undefined> = store.get(sessionId);
    current.onsuccess = () => { if (current.result?.deleted) store.delete(sessionId); };
  });
}
