import { createP2PStorageBackend, joinSwarm, P2PStore, type Mutation, type StorageBackendLike, type SwarmFactory } from "@keating/p2p-core";
import type { HostEvent, HostService } from "./host.js";

/** The page shows how many devices are connected; more often than this tells a person nothing. */
const STATS_INTERVAL_MS = 2_000;

/**
 * Announces this device in the background. Waiting for the network here would
 * keep the learner's own lessons from opening on a train.
 */
const joinInBackground: SwarmFactory = async (topic, replicate) => {
	const swarm = await joinSwarm(topic, replicate);
	void swarm.ready().catch(() => {});
	return {
		get peerCount() { return swarm.peerCount; },
		ready: async () => {},
		destroy: () => swarm.destroy(),
		onPeerChange: (listener) => swarm.onPeerChange(listener),
	};
};

/** Keeps the store on this computer: nothing is announced and no other device is looked for. */
const stayAlone: SwarmFactory = () => ({ peerCount: 0, ready: async () => {}, destroy: async () => {}, onPeerChange: () => () => {} });

/** The store itself. What a page may ask of it is the shell's decision, made before it calls. */
export class StoreService implements HostService {
	private opening: Promise<{ store: P2PStore; backend: StorageBackendLike }> | undefined;
	private statsTimer: ReturnType<typeof setTimeout> | undefined;
	private lastStats = 0;
	constructor(private readonly emit: HostEvent) {}

	async call(operation: string, params: Record<string, unknown>): Promise<unknown> {
		if (operation === "open") return this.open(params);
		if (!this.opening) throw new Error("The store is not open.");
		const { store, backend } = await this.opening;
		const storeName = params.storeName as string;
		const key = params.key as string;
		switch (operation) {
			case "get": return backend.get(storeName, key);
			case "set": return backend.set(storeName, key, params.value);
			case "delete": return backend.delete(storeName, key);
			case "keys": return backend.keys(storeName, (params.prefix as string | null) ?? undefined);
			case "getAllFromIndex": return backend.getAllFromIndex(storeName, params.indexName as string, params.direction as "asc" | "desc" | undefined);
			case "clear": return backend.clear(storeName);
			case "has": return backend.has(storeName, key);
			case "batch": return store.batch(params.mutations as Mutation[]);
			case "stats": return store.stats();
			case "quota": return backend.getQuotaInfo();
			case "requestPersistence": return backend.requestPersistence();
			default: throw new Error("Store operation is not known.");
		}
	}

	private async open(params: Record<string, unknown>): Promise<unknown> {
		if (this.opening) throw new Error("The store is already open.");
		const { directory, secret, label, network = true } = params;
		if (typeof directory !== "string" || !directory) throw new Error("The store needs a directory.");
		if (typeof secret !== "string" || !/^[0-9a-f]{64}$/.test(secret)) throw new Error("The store needs a secret of 32 bytes.");
		if (typeof network !== "boolean") throw new Error("Whether the store may use the network must be true or false.");
		this.opening = (async () => {
			const store = await P2PStore.open({
				storageDir: directory,
				userSecret: new Uint8Array(Buffer.from(secret, "hex")),
				label: typeof label === "string" ? label : undefined,
				joinSwarm: network ? joinInBackground : stayAlone,
			});
			store.onStats(() => { this.announceStats(store); });
			return { store, backend: createP2PStorageBackend(store) };
		})();
		try {
			return (await this.opening).store.stats();
		} catch (error) {
			this.opening = undefined;
			throw error;
		}
	}

	private announceStats(store: P2PStore): void {
		if (this.statsTimer) return;
		this.statsTimer = setTimeout(() => {
			this.statsTimer = undefined;
			this.lastStats = Date.now();
			try { this.emit("store.stats", store.stats()); } catch { /* The store is closing. */ }
		}, Math.max(0, this.lastStats + STATS_INTERVAL_MS - Date.now()));
	}

	async close(): Promise<void> {
		const opening = this.opening;
		if (!opening) return;
		const opened = await opening.catch(() => undefined);
		clearTimeout(this.statsTimer);
		this.statsTimer = undefined;
		await opened?.store.close();
	}
}
