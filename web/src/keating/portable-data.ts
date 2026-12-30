import type { SessionData, SessionMetadata } from "../types/session";
import { modelWithoutCredentials } from "../../../shared/account-sync/chat-sync-state";
import { chatSubject } from "./chat-home";
import { readmitChats } from "./flue/persistence";
import { sessionModelMetadata, sessionPreview, sessionSearchText, sessionUsage } from "../hooks/session-metadata";
import type { KeatingStorageImportResult, KeatingStoragePortableData } from "./storage";
import { exportLearning, importLearning, type PortableLearning } from "./portable-learning";
import type { KeatingSandboxPortableBundle } from "./sandbox-export";
import { getInitPromise, keatingStorage, sessions } from "../hooks/keating-storage";
import { buildSandboxPortableBundle, importSandboxPortableBundle } from "./sandbox-export";

export interface KeatingPortableSession {
	data: SessionData;
	metadata: SessionMetadata;
}

export interface KeatingPortableDataBundle {
	schemaVersion: 1;
	kind: "keating-portable-data";
	generatedAt: string;
	sessions: KeatingPortableSession[];
	storage: KeatingStoragePortableData;
	/** Absent in files from 4.2.28 and before. */
	learning?: PortableLearning;
	sandbox?: KeatingSandboxPortableBundle;
}

export interface KeatingPortableDataSources {
	sessions: KeatingPortableSession[];
	storage: KeatingStoragePortableData;
	learning?: PortableLearning;
	sandbox?: KeatingSandboxPortableBundle;
	generatedAt?: string;
}

export interface KeatingPortableImportResult extends KeatingStorageImportResult {
	sessions: number;
	/** Papers, repositories and courses the learner worked on. */
	studied: number;
	sandboxFilesImported: number;
	sandboxSnapshotsImported: number;
	sandboxCommitsImported: number;
}

function metadataForSession(data: SessionData, existing?: Partial<SessionMetadata>): SessionMetadata {
	return {
		id: data.id,
		...chatSubject(data),
		title: data.title,
		parentSessionId: data.parentSessionId,
		forkedAt: data.forkedAt,
		forkedFromMessageTimestamp: data.forkedFromMessageTimestamp,
		createdAt: data.createdAt,
		lastModified: data.lastModified,
		messageCount: data.messages.length,
		usage: existing?.usage ?? sessionUsage(data.messages),
		thinkingLevel: data.thinkingLevel,
		...sessionModelMetadata(data.model),
		preview: existing?.preview ?? sessionPreview(data.messages),
		searchText: existing?.searchText ?? sessionSearchText(data.messages),
		aiGeneratedTitle: existing?.aiGeneratedTitle ?? data.aiGeneratedTitle,
		generatedAlternative: existing?.generatedAlternative ?? data.generatedAlternative,
		hiddenAlternative: existing?.hiddenAlternative ?? data.hiddenAlternative,
		alternativeForMessageTimestamp: existing?.alternativeForMessageTimestamp ?? data.alternativeForMessageTimestamp,
		responsePreference: existing?.responsePreference ?? data.responsePreference,
	};
}

export function parseKeatingPortableDataBundle(value: unknown): KeatingPortableDataBundle {
	const bundle = value && typeof value === "object" ? value as KeatingPortableDataBundle : null;
	if (!bundle || bundle.schemaVersion !== 1 || bundle.kind !== "keating-portable-data") {
		throw new Error("Unsupported Keating portable data bundle.");
	}
	return bundle;
}

export function buildKeatingPortableDataBundleFromSources(sources: KeatingPortableDataSources): KeatingPortableDataBundle {
	return {
		schemaVersion: 1,
		kind: "keating-portable-data",
		generatedAt: sources.generatedAt ?? new Date().toISOString(),
		sessions: sources.sessions.map((session) => ({
			data: { ...session.data, model: session.data.model && modelWithoutCredentials(session.data.model) },
			metadata: metadataForSession(session.data, session.metadata),
		})),
		storage: sources.storage,
		...(sources.learning ? { learning: sources.learning } : {}),
		sandbox: sources.sandbox,
	};
}

export async function buildKeatingPortableDataBundle(options: { includeSandbox?: boolean } = {}): Promise<KeatingPortableDataBundle> {
	await getInitPromise();
	const metadata = await sessions.getAllMetadata();
	const loaded = await Promise.all(metadata.map(async (entry) => {
		const data = await sessions.loadSession(entry.id) as SessionData | null;
		return data ? { data, metadata: metadataForSession(data, entry) } : null;
	}));
	const sandbox = options.includeSandbox === false
		? undefined
		: await buildSandboxPortableBundle().catch(() => undefined);
	return buildKeatingPortableDataBundleFromSources({
		sessions: loaded.filter((entry): entry is KeatingPortableSession => Boolean(entry)),
		storage: await keatingStorage.exportPortableData(),
		learning: await exportLearning(),
		sandbox,
	});
}

/** Brings in the whole file or nothing of it. */
export async function importKeatingPortableDataBundle(bundle: KeatingPortableDataBundle): Promise<KeatingPortableImportResult> {
	const parsed = parseKeatingPortableDataBundle(bundle);
	await getInitPromise();
	const undo: (() => Promise<void>)[] = [];
	let storageResult: KeatingStorageImportResult;
	let sandboxResult: Awaited<ReturnType<typeof importSandboxPortableBundle>> | undefined;
	let chats: KeatingPortableSession[];
	let studied = 0;
	try {
		chats = (parsed.sessions ?? []).map((session) => ({ data: session.data, metadata: metadataForSession(session.data, session.metadata) }));
		undo.push(await sessions.saveAll(chats));
		const records = await keatingStorage.importRecords(parsed.storage ?? {});
		undo.push(records.undo);
		storageResult = records.result;
		if (parsed.learning) studied = await importLearning(parsed.learning, (step) => undo.push(step));
		if (parsed.sandbox) sandboxResult = await importSandboxPortableBundle(parsed.sandbox);
	} catch (error) {
		let undone = true;
		for (const step of undo.reverse()) await step().catch((cause: unknown) => { undone = false; console.warn("Could not undo a part of the import:", cause); });
		throw new Error(`${undone ? "Nothing was imported." : "Only a part of the file was imported. Import it again to complete it."} ${error instanceof Error ? error.message : String(error)}`, { cause: error });
	}
	await readmitChats(chats.map(({ data }) => data.id)).catch(() => {});
	if (typeof window !== "undefined") {
		window.dispatchEvent(new CustomEvent("keating:sessions-changed"));
		window.dispatchEvent(new CustomEvent("keating:artifacts-changed"));
	}
	return {
		...storageResult,
		sessions: chats.length,
		studied,
		sandboxFilesImported: sandboxResult?.filesImported ?? 0,
		sandboxSnapshotsImported: sandboxResult?.snapshotsImported ?? 0,
		sandboxCommitsImported: sandboxResult?.commitsImported ?? 0,
	};
}
