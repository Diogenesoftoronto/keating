import { describe, expect, test } from "bun:test";
import { validateCodeExplainerSpec } from "@keating/learner-contracts";
import type { ChangeWalkthrough } from "../../../shared/codebase/index.js";
import { filmOfChange } from "../keating/codebase/film";
import { codebaseMap } from "../keating/codebase/map";
import { INDEX, SHA } from "./fixtures/codebase";

const cite = (path: string, startLine: number, endLine: number, sha = SHA) => ({ path, startLine, endLine, sha, excerptHash: "0".repeat(16) });
const step = (id: string, path: string, after?: string): ChangeWalkthrough["steps"][number] => ({
	id, kind: after ? "added" : "moved", title: `\`${id}\` is new`, what: `Adds \`${id}\`.`, why: "Two callers needed it.", path, module: "src", symbols: [id], before: null,
	after: cite(path, 10, 12), excerpts: after ? { after } : {},
});
const walkthrough = (steps: ChangeWalkthrough["steps"]): ChangeWalkthrough => ({
	schemaVersion: 1, repo: { owner: "acme", name: "serve" }, from: "0".repeat(40), to: SHA, title: "Load settings from a file", summary: "The server reads its settings from disk.", steps, affected: { modules: ["src"], stops: [], questions: [] },
});
const CODE = "export function load() {\n  return read();\n}";

describe("the film of a change", () => {
	test("has a scene for every step with lines, under the step's own id, so the page can follow it", () => {
		const film = filmOfChange(walkthrough([step("load", "src/load.ts", CODE), step("save", "src/save.ts", CODE), step("lost", "src/lost.ts")]), { paths: ["src/load.ts", "src/save.ts", "src/other.ts"], opening: "Here is what changed since you last looked." })!;
		expect(film.steps).toBe(2);
		const ids = film.spec.scenes.map((scene) => scene.id);
		expect(ids).toContain("load");
		expect(ids).toContain("save");
		expect(ids).not.toContain("lost");
		expect(film.spec.scenes[0]!.narration).toContain("since you last looked");
		expect(validateCodeExplainerSpec(film.spec)).toBe(true);
	});

	test("shows what happened to whole files when the host said so", () => {
		const change = (path: string, status: "added" | "removed" | "modified" | "renamed", previousPath?: string) => ({ path, status, additions: 1, deletions: 1, ...(previousPath ? { previousPath } : {}) });
		const film = filmOfChange(walkthrough([step("load", "src/load.ts", CODE)]), { changed: [change("src/load.ts", "added"), change("src/old.ts", "removed"), change("src/new-name.ts", "renamed", "src/name.ts")] })!;
		expect(JSON.stringify(film.spec)).toContain("src/old.ts");
		expect(JSON.stringify(film.spec)).toContain("src/new-name.ts");
	});

	test("opens on the map of the repository, which has the files it goes to", () => {
		const { atlas } = codebaseMap(INDEX);
		const { path } = INDEX.files[0]!;
		const [title, map] = filmOfChange(walkthrough([step("load", path, CODE)]), { atlas })!.spec.scenes;
		expect([title!.layout.type, map!.layout.type]).toEqual(["title", "map"]);
		expect(JSON.stringify(map)).toContain(path);
	});

	test("is not offered when no step has lines to show", () => {
		expect(filmOfChange(walkthrough([step("lost", "src/lost.ts")]))).toBeUndefined();
	});
});
