import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { buildCodebaseIndex, buildTour, CODEBASE_ANALYSER_VERSION, createMemorySource, galleryRepo, RepoSourceError, type ForgeKind, type LocatedRepo, type RepoRef, type RepoSourceErrorDetail } from "../../../shared/codebase/index";
import { recorded, replay } from "../../../test/fixtures/codebase/replay";
import { changeExample, codePath, codeSplat, isSameRepository, linkName, parseCodePath, progressKey, repositoryKey, repositoryName, repositorySplat, savedSplat, sourceUrl, splatOfKey } from "../keating/codebase/address";
import { readCourseChange } from "../keating/codebase/course-change";
import { topicOf } from "../keating/codebase/course-records";
import type { IndexerRequest } from "../keating/codebase/indexer.worker";
import { askedChange, createTexts, explainFailure, openChange, openCodebase, openProgress, resetCatalogue, updateCodebase } from "../keating/codebase/library";
import { emptyProgress, withStopRead } from "../keating/codebase/progress";
import { listCodebases, resetCodebaseStore, saveCodebase, saveProgress, saveTexts, snapshotId, type SavedCodebase } from "../keating/codebase/store";
import { repositoryTopic } from "../keating/codebase/topic";
import { BANK, INDEX, SHA, TEXTS, TOUR } from "./fixtures/codebase";

const DID = "did:plc:fpp3tb3sxtikwyfxt3pi7gdl";
const RID = "rad:z6QuhJTtgFCZGyQZhRMZmZKJ3SVG";
const PATCH = "2f43a4a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6";
const GITHUB: LocatedRepo = INDEX.repo;
const TANGLED: LocatedRepo = { ...INDEX.repo, kind: "tangled", id: DID, owner: "bomb.sh", name: "args" };
const RADICLE: LocatedRepo = { ...INDEX.repo, kind: "radicle", id: RID, owner: null, name: "rad-ci", host: "seed.example.org" };

function linked(path: string, hash = ""): RepoRef {
	const parsed = parseCodePath(path, hash);
	if (!parsed.ok) throw new Error(`${path}: ${parsed.message}`);
	return parsed.ref;
}

/** A copy as the store keeps it. The one of a GitHub repository has the shape it had when GitHub was the only forge. */
function saved(repo: LocatedRepo, rest: Partial<SavedCodebase> = {}): SavedCodebase {
	const { host, ...identity } = repo;
	return {
		key: repositoryKey(repo), repo, ref: null, defaultBranch: "main", description: null, origin: "indexed", languages: ["typescript"], files: 3, lines: 33,
		stops: TOUR.stops.length, questions: BANK.questions.length, savedAt: 1, openedAt: 1, checkedAt: 1,
		documents: { index: { ...INDEX, repo: identity }, tour: TOUR, questions: BANK, updates: [], blobs: {} }, ...rest,
	};
}

/** Stands in for the indexer: notes what it is asked, and answers with `result`. */
function indexer(result: unknown) {
	const asked: IndexerRequest[] = [];
	return {
		asked,
		worker: () => {
			const worker = new EventTarget() as Worker;
			worker.postMessage = (request: IndexerRequest) => {
				asked.push(structuredClone(request));
				queueMicrotask(() => worker.dispatchEvent(new MessageEvent("message", { data: { kind: "done", result } })));
			};
			worker.terminate = () => undefined;
			return worker;
		},
	};
}
const built = (repo: LocatedRepo, rest: object = {}) => {
	const { host, ...identity } = repo;
	return { index: { ...INDEX, repo: identity }, texts: Object.entries(TEXTS), blobs: {}, tour: TOUR, questions: BANK, description: "Runs a thing.", defaultBranch: "main", ref: null, ...(host ? { host } : {}), ...rest };
};
/** Neither the network nor the indexer is there. */
const offline = { fetch: async () => { throw new Error("offline"); }, worker: (): Worker => { throw new Error("The repository was read again."); } };

beforeEach(() => {
	globalThis.indexedDB = new IDBFactory();
	resetCodebaseStore();
	resetCatalogue();
});

describe("addresses", () => {
	test("a link from any forge opens with the page's own address in front of it", () => {
		for (const [link, address] of [
			["https://github.com/acme/serve/pull/12", "acme/serve/pull/12"],
			["https://tangled.org/bomb.sh/args", "tangled.org/bomb.sh/args"],
			["tangled.org/bomb.sh/args/blob/main/src/index.ts", "tangled.org/bomb.sh/args/blob/main/src/index.ts"],
			["tangled.org/bomb.sh/args/pulls/5071", "tangled.org/bomb.sh/args/pulls/5071"],
			[`tangled.org/${DID}`, `tangled.org/${DID}`],
			[RID, RID],
			// Browsers and proxies join the two slashes of an address inside another.
			[`https:/radicle.network/nodes/seed.example.org/${RID}/tree/main/src`, `nodes/seed.example.org/${RID}/tree/main/src`],
			[`${RID}/patches/${PATCH}`, `${RID}/patches/${PATCH}`],
			[encodeURIComponent(RID), RID],
		] as const) expect([link, codePath(linked(link))]).toEqual([link, `/code/${address}`]);
		expect(linked(`${RID}/tree/main/src/lib.rs`, "#L4").lines).toEqual({ start: 4, end: 4 });
	});

	test("what goes to the router is not escaped twice", () => {
		const ref = linked("acme/serve/blob/main/docs/read me#1.md");
		expect(codeSplat(ref)).toBe("acme/serve/blob/main/docs/read me#1.md");
		expect(codePath(ref)).toBe("/code/acme/serve/blob/main/docs/read%20me%231.md");
		expect(linked(codeSplat(ref))).toEqual(ref);
	});

	test("a saved copy leads back to the same folder and branch", () => {
		expect(savedSplat(saved(GITHUB))).toBe("acme/serve");
		expect(savedSplat(saved({ ...GITHUB, subpath: "src" }))).toBe("acme/serve/tree/main/src");
		expect(savedSplat(saved(GITHUB, { ref: "dev" }))).toBe("acme/serve/tree/dev");
		// A commit is opened to be read here, not to be reviewed.
		expect(savedSplat(saved(GITHUB, { ref: SHA }))).toBe(`acme/serve/tree/${SHA}`);
		expect(savedSplat(saved(TANGLED))).toBe("tangled.org/bomb.sh/args");
		expect(savedSplat(saved(RADICLE))).toBe(`nodes/seed.example.org/${RID}`);
		expect(savedSplat(saved({ ...RADICLE, host: "seed.radicle.xyz", subpath: "src" }, { ref: "feature/x" }))).toBe(`${RID}/tree/feature/x/src`);
		for (const repo of [GITHUB, TANGLED, RADICLE]) expect(isSameRepository(linked(savedSplat(saved(repo))), repo)).toBe(true);
	});

	test("each forge has its names, links and examples", () => {
		expect([GITHUB, TANGLED, RADICLE].map(repositoryName)).toEqual(["acme/serve", "bomb.sh/args", "rad-ci"]);
		expect([GITHUB, TANGLED, RADICLE].map(repositoryTopic)).toEqual(["acme/serve", "bomb.sh/args", "radicle/rad-ci"]);
		expect(["acme/serve", "tangled.org/bomb.sh/args", RID].map((link) => linkName(linked(link)))).toEqual(["acme/serve", "bomb.sh/args", "rad:z6QuhJTtgFCZ…"]);
		const lines = { path: "src/cli.ts", startLine: 5, endLine: 8 };
		expect([GITHUB, TANGLED, RADICLE].map((repo) => sourceUrl(repo, lines))).toEqual([
			`https://github.com/acme/serve/blob/${SHA}/src/cli.ts#L5-L8`, `https://tangled.org/${DID}/blob/${SHA}/src/cli.ts#L5-8`, `https://radicle.network/nodes/seed.example.org/${RID}/tree/${SHA}/src/cli.ts#L5`,
		]);
		expect([GITHUB, TANGLED, RADICLE].map(changeExample)).toEqual(["https://github.com/acme/serve/pull/…", "tangled.org/bomb.sh/args/pulls/…", `${RID}/patches/…`]);
	});
});

describe("what is already on a learner's device", () => {
	test("keys of GitHub repositories are what they were", () => {
		expect(repositoryKey({ owner: "Acme", name: "Serve" })).toBe("acme/serve");
		expect(repositoryKey({ owner: "Acme", name: "Serve", subpath: "Src" })).toBe("acme/serve/src");
		expect(snapshotId(GITHUB)).toBe(`acme/serve@${SHA}`);
		// Capital letters matter in an id.
		expect(repositoryKey({ ...RADICLE, subpath: "src" })).toBe(`${RID}/src`);
		// Progress without its code still leads back, where the key alone says where to.
		expect(linked(splatOfKey("acme/serve")!)).toMatchObject({ forge: "github", owner: "acme", repo: "serve" });
		expect(linked(splatOfKey(RID)!)).toMatchObject({ forge: "radicle", id: RID });
		expect(["acme/serve/src", `${RID}/src`, "local/serve", "did:plc:abc"].map(splatOfKey)).toEqual([undefined, undefined, undefined, undefined]);
		expect(snapshotId(TANGLED)).toBe(`${DID}@${SHA}`);
	});

	test("a GitHub repository opens with its progress and its text", async () => {
		await saveCodebase({ ...saved(GITHUB), key: "acme/serve" });
		await saveTexts(`acme/serve@${SHA}`, Object.entries(TEXTS));
		await saveProgress(withStopRead(emptyProgress("acme/serve", SHA, 1), "entry", 2));
		for (const link of ["acme/serve", "Acme/Serve", "acme/serve/tree/main", "acme/serve/blob/main/src/cli.ts"]) {
			const ref = linked(link);
			const opened = await openCodebase(ref, offline);
			expect(opened.key).toBe("acme/serve");
			expect((await openProgress(progressKey(ref, opened.repo)))?.stops).toEqual({ entry: 2 });
			expect(await createTexts(opened.repo).read("src/cli.ts")).toBe(TEXTS["src/cli.ts"]);
		}
		await expect(openCodebase(linked("acme/other"), offline)).rejects.toThrow("read again");
		await expect(openCodebase(linked("acme/serve/tree/dev"), offline)).rejects.toThrow("read again");
	});

	test("a Tangled repository is found by its name and by its id", async () => {
		await saveCodebase(saved(TANGLED));
		await saveProgress(withStopRead(emptyProgress(DID, SHA, 1), "entry", 2));
		for (const link of ["tangled.org/bomb.sh/args", "tangled.org/Bomb.sh/Args", `tangled.org/${DID}`]) {
			const ref = linked(link);
			const opened = await openCodebase(ref, offline);
			expect(opened.key).toBe(DID);
			expect((await openProgress(progressKey(ref, opened.repo)))?.stops).toEqual({ entry: 2 });
		}
		// The same name on another forge is another repository.
		await expect(openCodebase(linked("bomb/args"), offline)).rejects.toThrow("read again");
	});

	test("a Radicle link to a file opens the copy that holds it, and one to a folder reads that folder", async () => {
		await saveCodebase(saved(RADICLE));
		for (const link of [RID, `nodes/other.example.org/${RID}`, `${RID}/tree/main/src/cli.ts`]) expect((await openCodebase(linked(link), offline)).key).toBe(RID);
		const { asked, worker } = indexer(built({ ...RADICLE, subpath: "src" }));
		expect((await openCodebase(linked(`${RID}/tree/main/src`), { ...offline, worker })).key).toBe(`${RID}/src`);
		expect(asked).toMatchObject([{ kind: "index", target: { forge: "radicle", repo: RID, subpath: "src", file: "src" } }]);
		expect((await openCodebase(linked(`${RID}/tree/main/src`), offline)).key).toBe(`${RID}/src`);
	});

	test("a branch with slashes in its name is remembered whole", async () => {
		const { worker } = indexer(built(GITHUB, { ref: "feature/x" }));
		expect((await openCodebase(linked("acme/serve/tree/feature/x"), { ...offline, worker })).ref).toBe("feature/x");
		const again = await openCodebase(linked("acme/serve/tree/feature/x"), offline);
		expect((await openCodebase(linked("acme/serve/blob/feature/x/src/cli.ts"), offline)).key).toBe("acme/serve");
		const update = indexer(null);
		await updateCodebase(again, { worker: update.worker });
		expect(update.asked).toMatchObject([{ kind: "update", target: { forge: "github", owner: "acme", repo: "serve", ref: "feature/x" } }]);
	});
});

describe("the gallery", () => {
	const names = { serve: ["acme/serve", { owner: "acme", name: "serve" }], args: ["tangled.org/bomb.sh/args", { kind: "tangled", id: DID, owner: "bomb.sh", name: "args" }], ci: [`radicle.network/${RID.slice(4)}`, { kind: "radicle", id: RID, owner: null, name: "rad-ci" }] } as const;
	/** What a server with three prepared repositories answers. Their documents are really built, because they are checked on the way in. */
	async function site() {
		const { index, files } = await buildCodebaseIndex(createMemorySource({ files: TEXTS, name: "serve" }));
		const tour = buildTour(index, files);
		const served = new Map<string, unknown>();
		const repositories = Object.values(names).map(([folder, name]) => {
			const pick = { ...name, reason: "Small enough to read whole.", teaches: ["Routing", "Streams"], license: "MIT" };
			const repo = { ...index.repo, ...galleryRepo(pick), sha: SHA };
			for (const [document, value] of Object.entries({ index: { ...index, repo }, tour, questions: { schemaVersion: 1, repo: tour.repo, seed: "x", questions: [] } })) served.set(`/codebases/${folder}/${document}.json`, value);
			const { languages, analysedFiles, lines } = index.stats;
			return { ...pick, description: "Runs a thing.", sha: SHA, committedAt: null, defaultBranch: "main", languages, files: analysedFiles, lines, modules: index.modules.length, stops: tour.stops.length, questions: 0 };
		});
		served.set("/codebases/index.json", { schemaVersion: 1, builtAt: "2026-12-28T00:00:00Z", repositories });
		return { ...offline, fetch: async (url: string) => served.has(url) ? Response.json(served.get(url)) : new Response("", { status: 404 }) };
	}

	test("a repository in it opens without asking its forge, by any link to it", async () => {
		const options = await site();
		for (const [link, key] of [
			["Acme/Serve", "acme/serve"], ["tangled.org/bomb.sh/args", DID], [`tangled.org/${DID}/blob/main/src/cli.ts`, DID], [RID, RID], [`https://radicle.network/nodes/any.example.org/${RID}/tree/main/src/cli.ts`, RID],
		] as const) {
			globalThis.indexedDB = new IDBFactory();
			resetCodebaseStore();
			const opened = await openCodebase(linked(link), options);
			expect(opened).toMatchObject({ key, origin: "gallery", repo: { sha: SHA } });
			expect(isSameRepository(linked(savedSplat(opened)), opened.repo)).toBe(true);
		}
		// Another branch, and the same name on another forge, are not what was prepared.
		for (const link of ["tangled.org/bomb.sh/args/tree/dev", "tangled.org/acme.org/serve"]) await expect(openCodebase(linked(link), options)).rejects.toThrow("read again");
	});

	test("a copy of it that an older Keating prepared makes room for the newer one, and still opens without the gallery", async () => {
		const options = await site();
		const old = saved(GITHUB, { origin: "gallery" });
		await saveCodebase({ ...old, documents: { ...old.documents, index: { ...old.documents.index, analyser: CODEBASE_ANALYSER_VERSION - 1 } } });
		expect((await openCodebase(linked("acme/serve"), offline)).documents.index.analyser).toBe(CODEBASE_ANALYSER_VERSION - 1);
		resetCatalogue();
		expect((await openCodebase(linked("acme/serve"), options)).documents.index.analyser).toBe(CODEBASE_ANALYSER_VERSION);
		expect((await openCodebase(linked("acme/serve"), offline)).documents.index.analyser).toBe(CODEBASE_ANALYSER_VERSION);
	});

	test("its own links lead to what it lists", () => {
		expect(Object.values(names).map(([, name]) => repositorySplat(galleryRepo({ ...name, reason: "", teaches: [], license: "MIT" })))).toEqual(["acme/serve", "tangled.org/bomb.sh/args", RID]);
	});
});

describe("reading a repository again", () => {
	test("an update that finds the same commit changes nothing", async () => {
		const copy = saved(RADICLE);
		await saveCodebase(copy);
		const { asked, worker } = indexer(null);
		expect(await updateCodebase(copy, { worker })).toBe(copy);
		expect(asked).toMatchObject([{ kind: "update", target: { forge: "radicle", repo: RID, id: RID, host: "seed.example.org", ref: null, subpath: "" } }]);
		await Bun.sleep(5);
		expect((await listCodebases())[0]!.checkedAt).toBeGreaterThan(1);
	});

	test("an update keeps the id, and the seed that answered this time", async () => {
		const newer = "f".repeat(40);
		const walkthrough = { schemaVersion: 1, repo: { owner: null, name: "rad-ci", sha: newer }, from: SHA, to: newer, title: "One commit", summary: "", steps: [], affected: { modules: [], stops: [], questions: [] } };
		const { worker } = indexer({ codebase: built({ ...RADICLE, sha: newer, host: "oak.radicle.garden" }), walkthrough });
		const codebase = await updateCodebase(saved(RADICLE), { worker });
		expect(codebase).toMatchObject({ key: RID, repo: { sha: newer, host: "oak.radicle.garden" }, documents: { updates: [{ to: newer }] } });
	});

	test("the same commit, read again by a newer Keating, is no change to tell", async () => {
		const walkthrough = { schemaVersion: 1, repo: { owner: null, name: "rad-ci", sha: SHA }, from: SHA, to: SHA, title: "What changed in rad-ci", summary: "", steps: [], affected: { modules: [], stops: [], questions: [] } };
		const { worker } = indexer({ codebase: built(RADICLE, { description: "Read again." }), walkthrough });
		const codebase = await updateCodebase(saved(RADICLE), { worker });
		expect(codebase).toMatchObject({ description: "Read again.", documents: { updates: [] } });
	});

	test("a change is asked for with what the copy on this device knows", async () => {
		await saveCodebase(saved(TANGLED));
		await saveCodebase(saved(RADICLE));
		const { asked, worker } = indexer({});
		await openChange(linked("tangled.org/bomb.sh/args/pulls/5071"), { pull: "5071" }, { worker });
		await openChange(linked(`${RID}/patches/${PATCH}`), { pull: PATCH }, { worker });
		await openChange(linked("acme/unseen/pull/12"), { pull: 12 }, { worker });
		expect(asked.map((request) => request.target)).toEqual([
			{ forge: "tangled", owner: "bomb.sh", repo: "args", id: DID, host: undefined }, { forge: "radicle", owner: null, repo: RID, id: RID, host: "seed.example.org" }, { forge: "github", owner: "acme", repo: "unseen", id: undefined, host: undefined },
		]);
		expect(asked.map((request) => "nearby" in request)).toEqual([true, true, false]);
	});
});

describe("asking for one change", () => {
	test("by a link, or by the short name its forge has for it", () => {
		for (const [asked, repo, change] of [
			["12", GITHUB, { pull: 12 }], ["#12", GITHUB, { pull: 12 }], ["abc1234", GITHUB, { commit: "abc1234" }], ["https://github.com/Acme/Serve/pull/7", GITHUB, { pull: 7 }],
			["#5071", TANGLED, { pull: 5071 }], [SHA, TANGLED, { commit: SHA }], ["https://tangled.org/bomb.sh/args/pulls/5071", TANGLED, { pull: "5071" }], [`tangled.org/${DID}/commit/${SHA}`, TANGLED, { commit: SHA }],
			[PATCH, RADICLE, { pull: PATCH }], [`https://radicle.network/nodes/any.example.org/${RID}/patches/${PATCH}`, RADICLE, { pull: PATCH }], [`${RID}/commits/${SHA}`, RADICLE, { commit: SHA }],
		] as const) expect([asked, askedChange(` ${asked} `, repo)]).toEqual([asked, { change }]);
	});

	test("and says what is wrong with anything else", () => {
		const problem = (asked: string, repo: LocatedRepo) => (askedChange(asked, repo) as { problem: string }).problem;
		expect(problem("acme/other/pull/1", GITHUB)).toBe("That link is to acme/other. Open it from the Codebases page.");
		expect(problem("bomb.sh/other", TANGLED)).toBe("That link is to bomb.sh/other. Open it from the Codebases page.");
		expect(problem("acme/serve", GITHUB)).toBe("That link is not to a commit or a pull request.");
		expect(problem(RID, RADICLE)).toBe("That link is not to a commit or a patch.");
		expect(problem("12", RADICLE)).not.toBeUndefined();
		expect(problem(PATCH.slice(0, 7), RADICLE)).toBe(`Radicle needs the whole id of a patch, and ${PATCH.slice(0, 7)} is only the start of one. Copy it, or the link, from the page of the patch.`);
		expect(problem("", GITHUB)).not.toBeUndefined();
	});
});

describe("what went wrong", () => {
	const failure = (detail: RepoSourceErrorDetail, said: string, link: string) => explainFailure(new RepoSourceError(detail, said), linked(link));

	test("GitHub's messages are what they were", () => {
		expect(failure({ code: "not_found", what: "repository" }, "", "acme/serve")).toEqual({ title: "No public repository there", retry: false, message: "GitHub has no public repository called acme/serve. Check the spelling. Private repositories cannot be read from the browser: run `keating codebase index` in a local checkout instead." });
		expect(failure({ code: "not_found", what: "ref" }, "acme/serve has nothing named x.", "acme/serve")).toEqual({ title: "That link points at nothing", message: "acme/serve has nothing named x.", retry: false });
		expect(failure({ code: "rate_limited", resetAt: null, authenticated: false }, "", "acme/serve")).toEqual({ title: "GitHub's hourly limit is used up", retry: true, message: "GitHub lets one network ask 60 questions an hour without signing in. Try again in a while. Repositories in the gallery, and ones you have opened before, still work." });
		expect(failure({ code: "tree_truncated", directories: ["src"] }, "", "acme/serve")).toEqual({ title: "Too big to open whole", message: "acme/serve has more files than GitHub will list at once. Choose the folder you want to learn.", folders: ["src"], retry: false });
		expect(failure({ code: "forbidden" }, "GitHub does not allow reading acme/serve.", "acme/serve")).toEqual({ title: "GitHub will not share this repository", message: "GitHub does not allow reading acme/serve.", retry: false });
		expect(failure({ code: "network", status: null }, "", "acme/serve")).toEqual({ title: "GitHub could not be reached", message: "Check your connection and try again. Repositories you have opened before work offline.", retry: true });
		expect(explainFailure(new Error("odd"), linked("acme/serve"))).toEqual({ title: "This repository could not be read", message: "odd", retry: true });
	});

	test("a server that does not answer is named, and nobody else is blamed for it", () => {
		expect(failure({ code: "rate_limited", resetAt: null, authenticated: false }, "GitHub is asking visitors to slow down.", "acme/serve")).toMatchObject({ title: "GitHub is busy", retry: true });
		const knot = failure({ code: "network", status: null, host: "knot.example.org" }, "The knot knot.example.org did not answer.", "tangled.org/bomb.sh/args");
		expect(knot).toMatchObject({ title: "The knot knot.example.org did not answer", retry: true });
		expect(knot.message).toContain("servers called knots");
		const itself = failure({ code: "network", status: null, host: "api.tangled.org" }, "Tangled did not answer.", "tangled.org/bomb.sh/args");
		expect(itself).toEqual({ title: "Tangled did not answer", message: "Check your connection and try again in a while. Repositories you have opened before work offline.", retry: true });
		const seed = failure({ code: "network", status: 502, host: "seed.example.org" }, "The Radicle seed seed.example.org answered with an error (502).", RID);
		expect(seed).toMatchObject({ title: "The Radicle seed seed.example.org answered with an error (502)", retry: true });
		expect(seed.message).toContain("servers called seeds");
		const busy = failure({ code: "rate_limited", resetAt: null, authenticated: false, host: "seed.example.org" }, "The Radicle seed seed.example.org is asking visitors to slow down.", RID);
		expect(busy).toEqual({ title: "Radicle is busy", message: "The Radicle seed seed.example.org is asking visitors to slow down. Try again in a while. Repositories in the gallery, and ones you have opened before, still work.", retry: true });
	});

	test("nothing said about one forge names another, whatever goes wrong", () => {
		const details: RepoSourceErrorDetail[] = [
			{ code: "not_found", what: "repository" }, { code: "not_found", what: "ref" }, { code: "not_found", what: "path" }, { code: "rate_limited", resetAt: Date.now() + 60_000, authenticated: false }, { code: "tree_truncated", directories: [] },
			{ code: "too_large" }, { code: "forbidden" }, { code: "network", status: null }, { code: "invalid_response" },
		];
		const names: Record<ForgeKind, string> = { github: "GitHub", tangled: "Tangled", radicle: "Radicle" };
		for (const [forge, link] of [["github", "acme/serve"], ["tangled", "tangled.org/bomb.sh/args"], ["radicle", RID]] as const) for (const detail of details) {
			const { title, message, retry } = failure(detail, "It said so.", link);
			for (const [other, name] of Object.entries(names)) if (other !== forge) expect(`${title} ${message}`).not.toContain(name);
			expect(message).toMatch(/\.$/);
			expect(title).not.toMatch(/\.$/);
			expect(retry).toBe(["rate_limited", "network", "invalid_response"].includes(detail.code));
		}
	});
});

describe("the text of files", () => {
	const HEAD = "0db73d473f4eb4a0464872103641335daad5d85c";
	const args: LocatedRepo = { ...TANGLED, sha: HEAD };
	let stub: { mockRestore(): void } | undefined;
	afterEach(() => { stub?.mockRestore(); stub = undefined; });
	const answer = (fetch: unknown) => { stub = spyOn(globalThis, "fetch").mockImplementation(fetch as typeof globalThis.fetch); };
	/** The recording asked for the latest commit by the name `HEAD`. Its id leads to the same one. */
	const replies = recorded("tangled-args");
	const [latest, reply] = Object.entries(replies).find(([url]) => url.includes("listCommitsByRef") && url.includes("HEAD"))!;
	replies[latest.replace("HEAD", HEAD)] = reply;
	const held = ["LICENSE", "README.md", "src/index.ts", "src/types.ts", "test/flags.test.ts"];
	/** An archive can leave files out, when their repository marks them so. */
	const paths = [...held, "package.json", "tsconfig.json"];
	const alone = (asked: string[]) => asked.filter((url) => url.includes("getBlob")).map((url) => new URL(url).searchParams.get("path"));

	test("many files come in one download, and stay on this device", async () => {
		const { fetch, asked } = replay(replies);
		answer(fetch);
		const texts = createTexts(args);
		await texts.fill(paths, 1_000_000);
		expect(asked.filter((url) => url.includes("getArchive"))).toHaveLength(1);
		expect([...new Set(alone(asked))]).toEqual(["package.json", "tsconfig.json"]);
		expect(texts.peek("LICENSE")).toStartWith("MIT License");
		expect(held.every((path) => texts.peek(path))).toBe(true);
		const before = asked.length;
		await texts.fill(held, 1_000_000);
		await Bun.sleep(5);
		expect(await createTexts(args).read("LICENSE")).toStartWith("MIT License");
		expect(asked).toHaveLength(before);
	});

	test("when that download fails, the files are not asked for one by one", async () => {
		const { fetch, asked } = replay(replies);
		answer((url: string, init?: object) => url.includes("getArchive") ? Promise.resolve(new Response("", { status: 451 })) : fetch(url, init));
		await expect(createTexts(args).fill(paths, 1_000_000)).rejects.toThrow("does not allow");
		expect(alone(asked)).toEqual([]);
	});

	test("a copy that is on no forge says that a file is missing", async () => {
		await expect(createTexts({ ...INDEX.repo, kind: "local", owner: null }).read("src/gone.ts")).rejects.toThrow("not on this device");
	});
});

describe("the course", () => {
	let stub: { mockRestore(): void } | undefined;
	afterEach(() => { stub?.mockRestore(); stub = undefined; });

	test("files its answers where the rest of a repository's practice is", () => {
		expect([GITHUB, TANGLED, RADICLE].map(topicOf)).toEqual([GITHUB, TANGLED, RADICLE].map(repositoryTopic));
	});

	for (const [repo, host] of [[GITHUB, "api.github.com"], [TANGLED, "api.tangled.org"], [RADICLE, "seed.example.org"]] as const) {
		test(`goes back to a commit on ${host}`, async () => {
			const { fetch, asked } = replay({});
			stub = spyOn(globalThis, "fetch").mockImplementation(fetch as typeof globalThis.fetch);
			await expect(readCourseChange(repo, { from: null, to: SHA, title: "", files: [] })).rejects.toThrow();
			expect(new URL(asked[0]!).host).toBe(host);
		});
	}
});
