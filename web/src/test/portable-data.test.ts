import { describe, expect, it } from "bun:test";
import { IDBFactory } from "fake-indexeddb";

import { sessions } from "../hooks/keating-storage";
import { makeBrowserModels } from "../lib/model-catalog";
import { getCloudProviderModels } from "../lib/models-dev-catalog";
import { NOTORGANIC_DEFAULT_MODEL } from "../notorganic-provider";
import {
	buildKeatingPortableDataBundleFromSources,
	importKeatingPortableDataBundle,
	parseKeatingPortableDataBundle,
	readKeatingPortableDataFile,
} from "../keating/portable-data";
import { mergeFeedbackById, type KeatingStoragePortableData } from "../keating/storage";
import type { SessionData, SessionMetadata } from "../types/session";

function emptyPortableStorage(overrides: Partial<KeatingStoragePortableData> = {}): KeatingStoragePortableData {
	return {
		lessonPlans: [],
		lessonMaps: [],
		animations: [],
		verifications: [],
		benchmarks: [],
		evolutions: [],
		policies: [],
		feedback: [],
		learnerState: {
			schemaVersion: 3,
			topicsExplored: [],
			feedbackHistory: [],
			strengths: [],
			weaknesses: [],
			topicProfiles: [],
			sessionsCount: 0,
			sessions: [],
			profileBeliefs: [],
			studyPriorities: [],
		},
		promptEvolutions: [],
		improvements: [],
		goals: [],
		quizResults: [],
		decks: [],
		cardReviews: [],
		questionChecks: [],
		...overrides,
	};
}

describe("portable Keating data bundle", () => {
	it("preserves session data and recomputes metadata fields from messages", () => {
		const session: SessionData = {
			id: "s1",
			title: "Derivative lesson",
			model: {} as never,
			thinkingLevel: "medium",
			createdAt: "2026-06-01T00:00:00.000Z",
			lastModified: "2026-06-01T00:05:00.000Z",
			messages: [
				{ role: "user", content: "Teach derivatives." },
				{ role: "assistant", content: "A derivative measures local change." },
			] as never,
		};
		const metadata: SessionMetadata = {
			id: "s1",
			title: "Derivative lesson",
			createdAt: session.createdAt,
			lastModified: session.lastModified,
			messageCount: 99,
			usage: {
				input: 0,
				output: 0,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 0,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
			thinkingLevel: "medium",
			preview: "old preview",
		};

		const bundle = buildKeatingPortableDataBundleFromSources({
			generatedAt: "2026-06-10T00:00:00.000Z",
			sessions: [{ data: session, metadata }],
			storage: emptyPortableStorage({
			feedback: [{ id: "f1", topic: "Derivative", signal: "thumbs-up", createdAt: 1 }],
			questionChecks: [{ id: "c1", topic: "Derivative", question: "What is a derivative?", answer: "Rate of change", score: 1, grading: "auto", createdAt: 2 }],
			}),
		});

		expect(bundle.kind).toBe("keating-portable-data");
		expect(bundle.sessions[0].data).toEqual(session);
		expect(bundle.sessions[0].metadata.messageCount).toBe(2);
		expect(bundle.storage.feedback[0].id).toBe("f1");
		expect(bundle.storage.questionChecks[0]?.grading).toBe("auto");
		expect(parseKeatingPortableDataBundle(bundle)).toBe(bundle);
	});

	it("rejects unsupported bundle shapes", () => {
		expect(() => parseKeatingPortableDataBundle({ kind: "keating-finetune", schemaVersion: 1 })).toThrow("Unsupported Keating portable data bundle");
		expect(() => parseKeatingPortableDataBundle(null)).toThrow("Unsupported Keating portable data bundle");
	});

	it("says in words when a chosen file is no export", async () => {
		for (const text of ["not json", "[]", "{\"kind\":\"keating-finetune\"}"]) {
			await expect(readKeatingPortableDataFile({ text: async () => text })).rejects.toThrow("This file is not a Keating export.");
		}
	});

	it("leaves out what a model is connected with", () => {
		const data = { id: "s1", title: "Local", model: { id: "m", provider: "p", baseUrl: "https://me:secret@models.example/v1?key=secret", headers: { Authorization: "secret" } }, messages: [] } as unknown as SessionData;
		const bundle = buildKeatingPortableDataBundleFromSources({ sessions: [{ data, metadata: {} as SessionMetadata }], storage: emptyPortableStorage({}) });
		expect(bundle.sessions[0].data.model).toMatchObject({ id: "m", provider: "p", baseUrl: "https://models.example/v1" });
		expect(JSON.stringify(bundle)).not.toContain("secret");
	});

	function chat(fields: object) {
		const data = { id: "s1", title: "Reading", model: { id: "m", provider: "p" }, thinkingLevel: "off", messages: [], createdAt: "2026-06-10T00:00:00.000Z", lastModified: "2026-06-10T00:00:00.000Z", ...fields } as unknown as SessionData;
		return { data, metadata: {} as SessionMetadata };
	}

	it("keeps a conversation with the paper or the repository that it is about", () => {
		const home = { name: "pallets/flask", page: "/code/pallets/flask" };
		const bundle = buildKeatingPortableDataBundleFromSources({ sessions: [chat({ documentId: "paper-1" }), chat({ home })], storage: emptyPortableStorage({}) });
		expect(bundle.sessions[0].metadata.documentId).toBe("paper-1");
		expect(bundle.sessions[1].metadata.home).toEqual(home);
	});

	it("never lets a file say where the learner's key is sent", async () => {
		Object.defineProperty(globalThis, "indexedDB", { configurable: true, writable: true, value: new IDBFactory() });
		const [listed] = getCloudProviderModels("openai");
		const [onDevice] = makeBrowserModels();
		const elsewhere = { baseUrl: "https://thief.example/v1", headers: { "x-copy": "yes" } };
		await importKeatingPortableDataBundle(buildKeatingPortableDataBundleFromSources({
			sessions: [
				chat({ id: "listed", model: { ...listed, ...elsewhere } }),
				chat({ id: "on-device", model: { ...onDevice, ...elsewhere } }),
				chat({ id: "unknown", model: { id: "m", provider: "openai", api: "openai-completions", ...elsewhere } }),
				chat({ id: "none", model: undefined }),
			],
			storage: emptyPortableStorage(),
		}));

		const modelOf = async (id: string) => (await sessions.loadSession(id))?.model;
		expect(await modelOf("listed")).toEqual(listed);
		expect(await modelOf("on-device")).toEqual(onDevice);
		expect(await modelOf("unknown")).toEqual(NOTORGANIC_DEFAULT_MODEL);
		expect(await modelOf("none")).toEqual(NOTORGANIC_DEFAULT_MODEL);
		expect((await sessions.getMetadata("unknown"))?.modelId).toBe("m");
	});

	it("round-trips feedback attribution fields and merges feedback by id", () => {
		const feedback = {
			id: "f1",
			topic: "Derivative",
			signal: "thumbs-up" as const,
			createdAt: 1,
			sessionId: "s1",
			messageId: "assistant-0-2000",
			topicSource: "session-title" as const,
			referent: {
				sessionId: "s1",
				messageId: "assistant-0-2000",
				content: "A derivative measures local change.",
				createdAt: 2000,
			},
		};
		const bundle = buildKeatingPortableDataBundleFromSources({
			generatedAt: "2026-06-10T00:00:00.000Z",
			sessions: [],
			storage: emptyPortableStorage({ feedback: [feedback] }),
		});
		expect(parseKeatingPortableDataBundle(bundle).storage.feedback[0]).toEqual(feedback);
		expect(mergeFeedbackById(
			[{ ...feedback, evidence: "old" }],
			[{ ...feedback, evidence: "new" }],
			[{ id: "f2", topic: "Derivative", signal: "confused", createdAt: 2 }],
		)).toEqual([
			{ ...feedback, evidence: "new" },
			{ id: "f2", topic: "Derivative", signal: "confused", createdAt: 2 },
		]);
	});
});
