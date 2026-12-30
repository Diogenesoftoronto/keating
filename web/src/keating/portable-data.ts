import type { SessionData, SessionMetadata } from "../types/session";
import { modelWithoutCredentials } from "../../../shared/account-sync/chat-sync-state";
import { chatSubject } from "./chat-home";
import { readmitChats } from "./flue/persistence";
import { sessionModelMetadata, sessionPreview, sessionSearchText, sessionUsage } from "../hooks/session-metadata";
import { modelsForImportedChats } from "../lib/model-catalog";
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
	/** The file had the learner's bot in it. */
	bot: boolean;
	sandboxFilesImported: number;
	sandboxSnapshotsImported: number;
	sandboxCommitsImported: number;
	/** The file has a code history from before it was kept in git, which cannot be read any more. The rest came in. */
	olderSandboxLeftOut: boolean;
}

/** What came in, in one sentence for the learner. */
export function describeKeatingPortableImport(imported: KeatingPortableImportResult): string {
	const count = (value: number, one: string, many = `${one}s`) => `${value.toLocaleString()} ${value === 1 ? one : many}`;
	const artifacts = imported.lessonPlans + imported.lessonMaps + imported.animations + imported.verifications + imported.benchmarks
		+ imported.evolutions + imported.promptEvolutions + imported.improvements + imported.quizResults;
	return `Imported ${count(imported.sessions, "session")}, progress in ${count(imported.studied, "paper, codebase or course", "papers, codebases and courses")}, ${count(imported.feedback, "feedback record")}, ${count(artifacts, "artifact")}, ${count(imported.goals, "goal")}, and ${count(imported.sandboxCommitsImported, "sandbox commit")}.${
		imported.bot ? " Your bot has what it earned there." : ""}${
		imported.olderSandboxLeftOut ? " The code history in this file was left out. An earlier version of Keating kept it in a way that cannot be read any more." : ""}`;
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

/** Reads a file the learner chose. One that is no export says so in words, and nothing has been touched yet. */
export async function readKeatingPortableDataFile(file: Pick<File, "text">): Promise<KeatingPortableDataBundle> {
	try { return parseKeatingPortableDataBundle(JSON.parse(await file.text())); }
	catch (cause) { throw new Error("This file is not a Keating export. Choose the one that Keating saved as keating-portable-data.json.", { cause }); }
}

function whyNot(error: unknown): string {
	if (error instanceof Error && error.name === "QuotaExceededError") return "There is no room left on this device.";
	// What a browser says about a broken record is of no use to a learner.
	if (error instanceof TypeError || error instanceof DOMException || !(error instanceof Error)) return "A part of the file is damaged or missing.";
	return error.message;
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
	const modelFor = await modelsForImportedChats();
	const undo: (() => Promise<void>)[] = [];
	let storageResult: KeatingStorageImportResult;
	let sandboxResult: Awaited<ReturnType<typeof importSandboxPortableBundle>> | undefined;
	let chats: KeatingPortableSession[];
	let studied = 0;
	const olderSandboxLeftOut = (parsed.sandbox?.schemaVersion as number | undefined) === 1;
	try {
		chats = (parsed.sessions ?? []).map((session) => ({
			data: { ...session.data, model: modelFor(session.data.model) },
			// The list goes on naming the model that wrote the chat.
			metadata: metadataForSession(session.data, session.metadata),
		}));
		undo.push(await sessions.saveAll(chats));
		const records = await keatingStorage.importRecords(parsed.storage ?? {});
		undo.push(records.undo);
		storageResult = records.result;
		if (parsed.learning) studied = await importLearning(parsed.learning, (step) => undo.push(step));
		if (parsed.sandbox && !olderSandboxLeftOut) sandboxResult = await importSandboxPortableBundle(parsed.sandbox);
	} catch (error) {
		console.warn("Could not import the file:", error);
		let undone = true;
		for (const step of undo.reverse()) await step().catch((cause: unknown) => { undone = false; console.warn("Could not undo a part of the import:", cause); });
		throw new Error(`${undone ? "Nothing was imported." : "Only a part of the file was imported. Import it again to complete it."} ${whyNot(error)}`, { cause: error });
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
		bot: Boolean(parsed.learning?.bot),
		sandboxFilesImported: sandboxResult?.filesImported ?? 0,
		sandboxSnapshotsImported: sandboxResult?.snapshotsImported ?? 0,
		sandboxCommitsImported: sandboxResult?.commitsImported ?? 0,
		olderSandboxLeftOut,
	};
}
