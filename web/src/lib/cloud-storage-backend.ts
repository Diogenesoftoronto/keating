
import type { IndexedDBConfig, StorageBackend, StorageTransaction } from "../types.js";

/**
 * IndexedDB implementation of StorageBackend.
 * Provides multi-store key-value storage with transactions and quota management.
 */
export class IndexedDBStorageBackend implements StorageBackend {
	readonly kind = "indexeddb" as const;
	private dbPromise: Promise<IDBDatabase> | null = null;

	constructor(private config: IndexedDBConfig) {}

	private async getDB(): Promise<IDBDatabase> {
		if (!this.dbPromise) {
			this.dbPromise = new Promise((resolve, reject) => {
				const request = indexedDB.open(this.config.dbName, this.config.version);

				request.onerror = () => {
					this.dbPromise = null;
					reject(request.error);
				};
				request.onblocked = () => {
					console.warn(`${this.config.dbName} storage upgrade is blocked by an older open tab.`);
				};
				request.onsuccess = () => {
					const db = request.result;
					db.onversionchange = () => {
						db.close();
						this.dbPromise = null;
					};
					// The browser closed it, for example because the site's data was cleared. The next access opens it again.
					db.onclose = () => { this.dbPromise = null; };
					resolve(db);
				};

				request.onupgradeneeded = (_event) => {
					const db = request.result;

					// Declaratively reconcile stores and indices on every version bump.
					// Earlier versions only configured indices when creating a store,
					// which made later schema versions unable to add an index safely.
					for (const storeConfig of this.config.stores) {
						const store = db.objectStoreNames.contains(storeConfig.name)
							? request.transaction!.objectStore(storeConfig.name)
							: db.createObjectStore(storeConfig.name, {
								keyPath: storeConfig.keyPath,
								autoIncrement: storeConfig.autoIncrement,
							});

						if (storeConfig.indices) {
							for (const indexConfig of storeConfig.indices) {
								if (!store.indexNames.contains(indexConfig.name)) {
									store.createIndex(indexConfig.name, indexConfig.keyPath, {
										unique: indexConfig.unique,
									});
								}
							}
						}
					}
				};
			});
		}

		return this.dbPromise;
	}

	private promisifyRequest<T>(request: IDBRequest<T>): Promise<T> {
		return new Promise((resolve, reject) => {
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error);
		});
	}

	/** A write counts once its transaction commits. The request can succeed and still be taken back, for example when storage is full. */
	private async write(storeName: string, request: (store: IDBObjectStore) => IDBRequest): Promise<void> {
		const db = await this.getDB();
		const tx = db.transaction(storeName, "readwrite");
		await new Promise<void>((resolve, reject) => {
			tx.oncomplete = () => resolve();
			tx.onabort = () => reject(tx.error ?? new Error("Storage transaction aborted"));
			request(tx.objectStore(storeName));
		});
	}

	async get<T = unknown>(storeName: string, key: string): Promise<T | null> {
		const db = await this.getDB();
		const tx = db.transaction(storeName, "readonly");
		const store = tx.objectStore(storeName);
		const result = await this.promisifyRequest(store.get(key));
		return result ?? null;
	}

	async set<T = unknown>(storeName: string, key: string, value: T): Promise<void> {
		// If store has keyPath, only pass value (in-line key)
		// Otherwise pass both value and key (out-of-line key)
		await this.write(storeName, (store) => store.keyPath ? store.put(value) : store.put(value, key));
	}

	async delete(storeName: string, key: string): Promise<void> {
		await this.write(storeName, (store) => store.delete(key));
	}

	async keys(storeName: string, prefix?: string): Promise<string[]> {
		const db = await this.getDB();
		const tx = db.transaction(storeName, "readonly");
		const store = tx.objectStore(storeName);

		if (prefix) {
			// Use IDBKeyRange for efficient prefix filtering
			const range = IDBKeyRange.bound(prefix, `${prefix}\uffff`, false, false);
			const keys = await this.promisifyRequest(store.getAllKeys(range));
			return keys.map((k) => String(k));
		} else {
			const keys = await this.promisifyRequest(store.getAllKeys());
			return keys.map((k) => String(k));
		}
	}

	async getAllFromIndex<T = unknown>(
		storeName: string,
		indexName: string,
		direction: "asc" | "desc" = "asc",
	): Promise<T[]> {
		const db = await this.getDB();
		const tx = db.transaction(storeName, "readonly");
		const store = tx.objectStore(storeName);
		const index = store.index(indexName);

		// One request instead of one event-loop round trip per session. getAll
		// preserves index-key/primary-key ordering, including equal timestamps.
		const results = await this.promisifyRequest(index.getAll()) as T[];
		return direction === "desc" ? results.reverse() : results;
	}

	async clear(storeName: string): Promise<void> {
		await this.write(storeName, (store) => store.clear());
	}

	async has(storeName: string, key: string): Promise<boolean> {
		const db = await this.getDB();
		const tx = db.transaction(storeName, "readonly");
		const store = tx.objectStore(storeName);
		const result = await this.promisifyRequest(store.getKey(key));
		return result !== undefined;
	}

	async transaction<T>(
		storeNames: string[],
		mode: "readonly" | "readwrite",
		operation: (tx: StorageTransaction) => Promise<T>,
	): Promise<T> {
		const db = await this.getDB();
		const idbTx = db.transaction(storeNames, mode);
		const committed = new Promise<void>((resolve, reject) => {
			idbTx.oncomplete = () => resolve();
			idbTx.onabort = () => reject(idbTx.error ?? new Error("Storage transaction aborted"));
			idbTx.onerror = () => reject(idbTx.error ?? new Error("Storage transaction failed"));
		});
		// Attach immediately: a request can abort before the operation rejects.
		void committed.catch(() => {});

		const storageTx: StorageTransaction = {
			get: async <T>(storeName: string, key: string) => {
				const store = idbTx.objectStore(storeName);
				const result = await this.promisifyRequest(store.get(key));
				return (result ?? null) as T | null;
			},
			set: async <T>(storeName: string, key: string, value: T) => {
				const store = idbTx.objectStore(storeName);
				// If store has keyPath, only pass value (in-line key)
				// Otherwise pass both value and key (out-of-line key)
				if (store.keyPath) {
					await this.promisifyRequest(store.put(value));
				} else {
					await this.promisifyRequest(store.put(value, key));
				}
			},
			delete: async (storeName: string, key: string) => {
				const store = idbTx.objectStore(storeName);
				await this.promisifyRequest(store.delete(key));
			},
		};

		try {
			const result = await operation(storageTx);
			// Request success precedes durable commit. OAuth navigation must wait.
			await committed;
			return result;
		} catch (error) {
			try { idbTx.abort(); } catch { /* Already settled. */ }
			throw error;
		}
	}

	async getQuotaInfo(): Promise<{ usage: number; quota: number; percent: number }> {
		if (navigator.storage?.estimate) {
			const estimate = await navigator.storage.estimate();
			return {
				usage: estimate.usage || 0,
				quota: estimate.quota || 0,
				percent: estimate.quota ? ((estimate.usage || 0) / estimate.quota) * 100 : 0,
			};
		}
		return { usage: 0, quota: 0, percent: 0 };
	}

	async requestPersistence(): Promise<boolean> {
		if (navigator.storage?.persist) {
			return await navigator.storage.persist();
		}
		return false;
	}
}
