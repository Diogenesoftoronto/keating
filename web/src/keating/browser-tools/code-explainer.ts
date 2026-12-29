import type { AgentTool } from "@earendil-works/pi-agent-core";
import { CODE_EXPLAINER_CHANGES, CODE_EXPLAINER_THEMES, type CodeExplainerSpec } from "@keating/learner-contracts";
import type { ExplainerChapter } from "../../../../shared/code-explainer/index.js";
import type { KeatingStorage } from "../storage";
import { createTool, KeatingToolError } from "./shared";

const LINES = { startLine: { type: "integer" }, endLine: { type: "integer" } };
const PLACE = { path: { type: "string" }, ...LINES };
const range = (properties: Record<string, unknown>, description: string) => ({ type: "object", description, required: Object.keys(LINES), properties });

/** The fields of an outline and of a finished spec, so either can be passed on just as it was written. */
const FILM = {
	title: { type: "string", description: "What the film is about, in a few words." },
	subtitle: { type: "string", description: "One line under the title." },
	kind: { type: "string", enum: ["tour", "change"], description: "Goes with steps. tour: how some code works. change: what an edit did." },
	steps: {
		type: "array",
		description: "The code to show, two to six pieces in the order that explains it best. Keating adds the opening, the file tree, a diagram and the recap.",
		items: {
			type: "object",
			required: ["title", "why", ...Object.keys(PLACE)],
			properties: {
				title: { type: "string", description: "What this step shows, in a few words." },
				why: { type: "string", description: "What the narrator says: what this code does and why it matters. One to four plain sentences, written for the ear." },
				...PLACE,
				focus: { type: "array", items: range({ ...LINES, note: { type: "string" } }, "Lines, with a few words shown beside them."), description: "Lines to light up one after another. All of them lie inside the step's own." },
				symbols: { type: "array", items: { type: "string" }, description: "Names this code defines, the main one first." },
				edges: {
					type: "array",
					description: "Where this code leads, drawn as arrows.",
					items: { type: "object", required: ["to"], properties: { to: { type: "string", description: "The path or symbol of another step, or a name outside the film." }, label: { type: "string", description: "How, for example: calls `load`" }, line: { type: "integer" } } },
				},
				change: { type: "string", enum: [...CODE_EXPLAINER_CHANGES], description: "Goes with kind change: what happened to this code." },
				before: { type: "object", required: Object.keys(PLACE), properties: PLACE, description: "The same code before the change." },
			},
		},
	},
	files: {
		type: "array",
		description: "The code itself, copied exactly as you read it. An excerpt will do if startLine says where it begins in the file.",
		items: {
			type: "object",
			required: ["path", "language", "source"],
			properties: { path: { type: "string" }, language: { type: "string" }, source: { type: "string" }, startLine: { type: "integer" }, revision: { type: "string", enum: ["before"], description: "Set on the old side of a change." } },
		},
	},
	check: { type: "object", required: ["question"], properties: { question: { type: "string" }, answer: { type: "string" } }, description: "Goes with steps: a question to end on, which the film has prepared the learner to answer." },
	opening: { type: "string", description: "Goes with steps: said after the title instead of announcing how many stops there are." },
	seconds: { type: "number", description: "Goes with steps: about how long to run, from 30 to 600. Sentences that do not fit are left out. Without it every sentence stays." },
	paths: { type: "array", items: { type: "string" }, description: "Other paths of the repository, drawn faintly around the ones in the film." },
	marks: { type: "array", items: { type: "object", required: ["path", "change"], properties: { path: { type: "string" }, change: { type: "string", enum: [...CODE_EXPLAINER_CHANGES] } } }, description: "Goes with kind change: what happened to whole files." },
	repo: { type: "object", required: ["name"], properties: { name: { type: "string" }, url: { type: "string" }, commit: { type: "string" }, baseCommit: { type: "string" } }, description: "Where the code comes from." },
	theme: { type: "string", enum: [...CODE_EXPLAINER_THEMES], description: "Leave out to follow the learner's light or dark theme." },
	version: { type: "integer", description: "1. Goes with scenes." },
	language: { type: "string", description: "Goes with scenes: the language of the narration when it is not English, such as fr." },
	scenes: {
		type: "array",
		items: { type: "object" },
		description: [
			"Instead of steps, for control over every scene: {id, title, narration, layout}. A layout is one of",
			"{type:\"title\", kicker?}; {type:\"tree\", root?, steps:[{cue?, paths}]};",
			"{type:\"code\", path, startLine, endLine, steps:[{cue?, note?, highlight:[{startLine, endLine}]}]};",
			"{type:\"diff\", before?:{path, startLine, endLine}, after?:{path, startLine, endLine}, steps:[{cue?, note?, before?:[lines], after?:[lines]}]};",
			"{type:\"flow\", nodes:[{id, label, path?}], edges:[{id, from, to, label?}], steps:[{cue?, nodes?:[id], edges?:[id]}]};",
			"{type:\"split\", code:{path, startLine, endLine}, flow:{nodes, edges}, steps:[{cue?, note?, highlight?, nodes?, edges?}]};",
			"{type:\"recap\", points:[{text, cue?}], check?:{question, answer?}}.",
			"A cue is some words of the narration, and its step begins when they are said.",
		].join(" "),
	},
};

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;

const PICTURES: Record<CodeExplainerSpec["scenes"][number]["layout"]["type"], string> = {
	title: "The title card.", map: "A map of the repository.", tree: "The file tree.", code: "Code.", diff: "Code before and after.", flow: "A diagram.", split: "Code beside a diagram.", recap: "What to remember.",
};

/** The film written out, for every place that lists, searches or reviews animations as text. */
function storyboard(spec: CodeExplainerSpec, chapters: readonly ExplainerChapter[]): string {
	return [`# Animation Storyboard: ${spec.title}`, ...chapters.flatMap(({ title, narration, start, duration, path, startLine, endLine }, index) => [
		"",
		`## Scene ${index + 1}: ${title} (${Math.round(start)}-${Math.round(start + duration)}s)`,
		`- **Visual**: ${PICTURES[spec.scenes[index]!.layout.type]}${path ? ` \`${path}\`, lines ${startLine} to ${endLine}.` : ""}`,
		`- **Narration**: ${narration.replace(/\s+/g, " ")}`,
	]), ""].join("\n");
}

/** Turns an outline or a finished spec into a film in the conversation, and keeps it in the learner's library. */
export function createCodeExplainerTool(storage: KeatingStorage): AgentTool {
	return createTool(
		"code_explainer",
		[
			"Make a short narrated film that walks the learner through real code. The lines you talk about light up as they are mentioned, and it has captions, chapters and a transcript.",
			"Use it when the learner asks for a video or a guided walkthrough of code. You write only data: `steps`, or `scenes` for control over each scene. Keating draws and times it.",
			"Read the code first and copy it exactly: the learner sees these lines as the real file. About a minute or two is a good length.",
		].join(" "),
		FILM,
		async (params) => {
			// The compiler carries an animation library, so it arrives with the first film.
			const { explainerChapters, outlineToSpec, planTiming, readExplainerInput } = await import("../../../../shared/code-explainer/index.js");
			const input = readExplainerInput(params);
			if (input.kind === "invalid") {
				throw new KeatingToolError("code_explainer", `The film was not made. Correct this and call the tool again:\n${input.issues.map((issue) => `- ${issue}`).join("\n")}`, "invalid-arguments");
			}
			const spec = input.kind === "outline" ? outlineToSpec(input.outline, input.files) : input.spec;
			const timing = planTiming(spec);
			const source = JSON.stringify(spec);
			const manifest = JSON.stringify({
				topic: spec.title, renderer: "hyperframes", kind: "code-explainer", duration: Math.floor(timing.total),
				scenes: spec.scenes.map((scene) => scene.title), generatedAt: new Date().toISOString(),
			}, null, 2);
			const saved = await storage.saveAnimation(spec.title, storyboard(spec, explainerChapters(spec, timing)), source, manifest);
			return [
				`[artifact://animation/${saved.id}]`,
				"",
				`The learner can now play “${spec.title}” in the conversation and in their library: ${spec.scenes.length} ${spec.scenes.length === 1 ? "scene" : "scenes"}, ${clock(timing.total)}. Say in a sentence or two what to watch for. Do not retell it.`,
				"",
				`<keating-code-explainer json=${JSON.stringify(source)} />`,
			].join("\n");
		},
		["title", "files"],
	);
}
