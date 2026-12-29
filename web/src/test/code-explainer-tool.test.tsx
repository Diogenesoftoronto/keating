import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { validateCodeExplainerSpec, type CodeExplainerSpec } from "@keating/learner-contracts";
import { AnimationPlayer } from "../components/AnimationPlayer";
import { CodeExplainerCard } from "../components/code-explainer/CodeExplainerCard";
import StoredFilm from "../components/code-explainer/StoredFilm";
import { parseInteractiveSegments } from "../components/interactive-segments";
import { parseStoryboard } from "../components/SceneRenderer";
import { createMediaTools } from "../keating/browser-tools/media";
import { classifyTool } from "../keating/security/policy";
import type { Animation, KeatingStorage } from "../keating/storage";

const source = "export function allow(path: string) {\n  if (path.startsWith(\"..\")) return false; // a > b </script>\n  return !path.includes(\"\\0\");\n}\n";
const outline = {
	title: "Who may read a file", kind: "tour",
	steps: [{ title: "The gate", why: "Every path passes `allow` first. A path that climbs out of the folder is refused.", path: "src/gate.ts", startLine: 1, endLine: 4, symbols: ["allow"], focus: [{ startLine: 2, endLine: 2, note: "No way up" }] }],
	files: [{ path: "src/gate.ts", language: "typescript", source }],
	check: { question: "What happens to ../secrets.txt?" },
};

type Saved = Pick<Animation, "topic" | "storyboard" | "scene" | "manifest">;

async function run(params: Record<string, unknown>) {
	const saved: Saved[] = [];
	const storage = { saveAnimation: async (topic: string, storyboard: string, scene: string, manifest: string) => { saved.push({ topic, storyboard, scene, manifest }); return { id: "film-1" }; } };
	const tool = createMediaTools(storage as unknown as KeatingStorage).find((candidate) => candidate.name === "code_explainer")!;
	try {
		const result = await tool.execute("call-1", params);
		return { saved, text: (result.content as Array<{ text?: string }>).map((part) => part.text ?? "").join("\n") };
	} catch (error) {
		return { saved, text: "", error: error as Error & { code: string } };
	}
}

function filmIn(text: string): CodeExplainerSpec {
	const found = parseInteractiveSegments(text).flatMap((segment) => segment.type === "code-explainer" ? [JSON.parse(JSON.parse(segment.json) as string) as unknown] : []);
	expect(found).toHaveLength(1);
	expect(validateCodeExplainerSpec(found[0])).toBe(true);
	return found[0] as CodeExplainerSpec;
}

describe("code_explainer tool", () => {
	test("an outline becomes a film in the conversation and in the library", async () => {
		const { text, saved } = await run(outline);
		const film = filmIn(text);
		expect(film.title).toBe(outline.title);
		// Quotes, angle brackets and a closing script tag in the code survive the trip through the transcript.
		expect(film.files[0]!.source).toBe(source);
		expect(film.scenes.map((scene) => scene.layout.type)).toEqual(["title", "code", "recap"]);
		expect(text).toContain("[artifact://animation/film-1]");
		expect(text).toContain("3 scenes, 0:");

		expect(saved).toHaveLength(1);
		expect(saved[0]!.topic).toBe(outline.title);
		expect(JSON.parse(saved[0]!.scene)).toEqual(film);
		expect(JSON.parse(saved[0]!.manifest)).toMatchObject({ kind: "code-explainer", topic: outline.title, scenes: film.scenes.map((scene) => scene.title) });
		// Lists, search and review read the storyboard, so it has to say what the film says.
		const written = parseStoryboard(saved[0]!.storyboard);
		expect(written.title).toBe(outline.title);
		expect(written.scenes.map((scene) => scene.title)).toEqual(film.scenes.map((scene) => scene.title));
		expect(written.scenes[1]!.visual).toContain("`src/gate.ts`, lines 1 to 4");
		expect(written.scenes[1]!.audio).toBe(film.scenes[1]!.narration);
	});

	test("a finished spec is played as it is", async () => {
		const spec = filmIn((await run(outline)).text);
		const again = await run(spec as unknown as Record<string, unknown>);
		expect(filmIn(again.text)).toEqual(spec);
	});

	test("says exactly what is wrong, and saves nothing", async () => {
		const outside = await run({ ...outline, steps: [{ ...outline.steps[0], endLine: 9 }] });
		expect(outside.error?.code).toBe("invalid-arguments");
		expect(outside.error?.message).toContain("steps[0] asks for lines 1-9 of \"src/gate.ts\", but files only has lines 1-4.");
		expect(outside.saved).toEqual([]);
		const empty = await run({ title: "Nothing to show", files: outline.files });
		expect(empty.error?.code).toBe("invalid-arguments");
		expect((await run({ ...outline, html: "<script>alert(1)</script>" })).error?.message).toContain("is not supported");
	});

	test("belongs to the tutor's tools and names every field it takes", () => {
		expect(classifyTool("code_explainer")).toMatchObject({ known: true, risk: "informational" });
		const tool = createMediaTools({} as KeatingStorage).find((candidate) => candidate.name === "code_explainer")!;
		for (const field of ["steps", "files", "scenes", "check"]) expect(tool.description).toContain(`\`${field}\``);
	});
});

describe("a film that was saved", () => {
	test("is prepared in the conversation and in the library, where its data never runs as a page", async () => {
		const { text, saved } = await run(outline);
		const card = renderToStaticMarkup(<CodeExplainerCard source={JSON.stringify(filmIn(text))} />);
		expect(card).toContain(outline.title);
		expect(card).toContain("Preparing the film");
		const stored = renderToStaticMarkup(<AnimationPlayer {...saved[0]!} renderer="hyperframes" />);
		expect(stored).toContain("Preparing the film");
		expect(stored).not.toContain("<iframe");
	});

	test("is checked again before it plays", async () => {
		const film = filmIn((await run(outline)).text);
		for (const bad of ["", "not json", "null", JSON.stringify({ ...film, version: 2 }), JSON.stringify({ ...film, scenes: [{ ...film.scenes[0], html: "<b>" }] })]) {
			expect(renderToStaticMarkup(<StoredFilm source={bad} />)).toContain("This film cannot be played.");
			expect(() => renderToStaticMarkup(<CodeExplainerCard source={bad} />)).not.toThrow();
		}
	});
});
