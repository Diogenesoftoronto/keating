import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { IndexedSymbol, TourEdge } from "../../../../shared/codebase/index.js";
import { createTool, KeatingToolError } from "../browser-tools/shared";
import { MOST_SAID, type AskedFilm, type FilmPlace } from "./films";
import type { CodeTexts } from "./library";
import type { CodebaseNavigator, CodeLocation } from "./navigate";
import { splitSource } from "./text";

/**
 * Lets the tutor answer with a film. It chooses the places and writes what is
 * said there. The code is taken from the repository, so a film can never show a
 * line that is not in it.
 */

export interface FilmHost {
	navigator: CodebaseNavigator;
	texts: CodeTexts;
	/** Keeps a film for the learner. Answers whether it is on their screen: it waits on the shelf when they are in the middle of a question. */
	keep(film: AskedFilm): boolean;
	/** What to say about a path that is not in the index. */
	missing(path: string): string;
}

const MOST_PLACES = 8;
/** As much code as a viewer can take in at one place. */
const MOST_LINES = 40;
const SYMBOLS = 8;

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
const line = (value: unknown) => typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
const nameOf = ({ name, parent }: IndexedSymbol) => parent ? `${parent}.${name}` : name;
const isComment = (text: string) => /^\s*(?:\/\/|\/?\*|#(?!include|\[|!)|--\s)/.test(text);
const isImport = (text: string) => /^\s*(?:import|from|use|using|require|#include)\b/.test(text);

/** What some lines define, the largest first, and what they are a part of. */
function definedIn({ file }: CodebaseNavigator, { path, startLine, endLine }: CodeLocation) {
	const symbols = file(path)!.symbols.filter((symbol) => symbol.kind !== "heading");
	const size = ({ line, endLine: last }: IndexedSymbol) => last - line;
	return {
		inside: symbols.filter(({ line }) => line >= startLine && line <= endLine).sort((a, b) => size(b) - size(a)).slice(0, SYMBOLS),
		around: symbols.filter(({ line, endLine: last }) => line < startLine && last >= startLine).sort((a, b) => size(a) - size(b)),
	};
}

/** One step as the tutor writes it, once its fields have been checked against the ones below. */
interface Step { title: string; why: string; path: string; start_line: number; end_line: number }

type Drafted = Omit<FilmPlace, "symbols" | "next"> & ReturnType<typeof definedIn>;

/** Where the code of a place names something, and whether it calls it. A call says more than a mention, and a mention more than an import. */
function useOf(navigator: CodebaseNavigator, from: Drafted, symbol: IndexedSymbol, path: string): Omit<TourEdge, "to"> | undefined {
	const named = new RegExp(`(?<![\\p{L}\\p{N}_$])${symbol.name.replace(/[$]/g, "\\$&")}(?![\\p{L}\\p{N}_$])(\\s*\\()?`, "u");
	const uses = splitSource(from.code).flatMap((text, offset) => {
		const found = isComment(text) ? null : named.exec(text);
		const definition = found && navigator.definition(from.path, symbol.name, from.startLine + offset);
		return definition?.path === path && definition.symbol === symbol ? [{ line: from.startLine + offset, weight: isImport(text) ? 0 : found![1] === undefined ? 1 : 2 }] : [];
	});
	const best = uses.reduce<typeof uses[number] | undefined>((known, use) => known && known.weight >= use.weight ? known : use, undefined);
	return best && { via: `${best.weight === 2 ? "calls" : "uses"} \`${nameOf(symbol)}\``, line: best.line };
}

/** Which places the code of one leads to, because it names what they define, or else what they are a part of. */
function leadsTo(navigator: CodebaseNavigator, from: Drafted, places: readonly Drafted[]): TourEdge[] {
	const edges: TourEdge[] = [];
	const named = new Set<IndexedSymbol>();
	for (const part of ["inside", "around"] as const) for (const to of places) {
		if (to === from || edges.some((edge) => edge.to === to.id)) continue;
		for (const symbol of to[part]) {
			// Two places in one class are both reached by its name, which says the same thing twice.
			const use = named.has(symbol) || from.around.includes(symbol) ? undefined : useOf(navigator, from, symbol, to.path);
			if (!use) continue;
			named.add(symbol);
			edges.push({ to: to.id, ...use });
			break;
		}
	}
	return edges;
}

export function createFilmTool({ navigator, texts, keep, missing }: FilmHost): AgentTool {
	const { index } = navigator;
	return createTool("make_film", [
		"Makes a short narrated film that walks through the code of this repository, and plays it beside the chat. You choose the places and write what is said at each.",
		"Keating takes the code itself from the repository, lights up every name as it is said, draws how the places connect and where they are on the map, and adds captions, chapters and a recap.",
		"Use it when the learner asks for a film or a video, or wants one when you offer it. Read every place first. Two to six places make a good film.",
	].join(" "), {
		title: { type: "string", description: "What the film is about, in a few words. The learner finds it on their shelf by this name." },
		steps: {
			type: "array", minItems: 1, maxItems: MOST_PLACES, description: "The places to go to, in the order that explains it best.",
			items: {
				type: "object", required: ["title", "why", "path", "start_line", "end_line"],
				properties: {
					title: { type: "string", description: "What this place shows, as a short statement. The recap repeats it." },
					why: { type: "string", description: `What the narrator says while these lines are on screen: what they do, and why that matters. Two to four plain sentences, written for the ear, in at most ${MOST_SAID} characters. Put names from the code in backticks, and leave out line numbers and symbols nobody can say.` },
					path: { type: "string", description: "Full path in the repository" },
					start_line: { type: "integer", minimum: 1 },
					end_line: { type: "integer", minimum: 1, description: `Five to twenty lines show best. At most ${MOST_LINES}.` },
				},
			},
		},
		opening: { type: "string", description: "One or two sentences said over the title: the question this film answers, or what to watch for." },
		question: { type: "string", description: "A question to end on, which the film has prepared them to answer. The learner can look up your answer afterwards." },
		answer: { type: "string", description: "The answer to that question, in one or two sentences." },
	}, async (params, signal) => {
		const steps = params.steps as Step[];
		const title = line(params.title);
		const wrong = steps.length > MOST_PLACES ? [`The film has ${steps.length} steps. Keep the ${MOST_PLACES} that matter most, or make two films.`] : [];
		const changed: string[] = [];
		const drafts: Drafted[] = [];
		for (const [position, step] of steps.slice(0, MOST_PLACES).entries()) {
			const say = (problem: string) => wrong.push(`Step ${position + 1}: ${problem}`);
			const [path, why, start] = [step.path.trim(), line(step.why), step.start_line];
			const file = navigator.file(path);
			if (!why) say("it says nothing. Write what the narrator says there.");
			if (!file) { say(missing(path)); continue; }
			if (start < 1 || start > file.lines) { say(`${path} has only ${file.lines} lines.`); continue; }
			const asked = Math.min(file.lines, Math.max(start, step.end_line));
			const end = Math.min(asked, start + MOST_LINES - 1);
			if (end < asked) changed.push(`Step ${position + 1} shows lines ${start} to ${end} only, because a place holds at most ${MOST_LINES}.`);
			const code = splitSource(await texts.read(path, signal)).slice(start - 1, end).join("\n");
			if (!code.trim()) { say(`lines ${start} to ${end} of ${path} are empty.`); continue; }
			const place = { path, startLine: start, endLine: end };
			drafts.push({ id: `place-${position + 1}`, title: line(step.title) || path, why, code, ...place, ...definedIn(navigator, place) });
		}
		if (wrong.length) throw new KeatingToolError("make_film", `The film was not made. Correct this and call make_film again:\n${wrong.map((problem) => `- ${problem}`).join("\n")}`, "invalid-arguments");

		const [opening, question, answer] = [params.opening, params.question, params.answer].map(line);
		const film: AskedFilm = {
			id: crypto.randomUUID().slice(0, 8), title, madeAt: Date.now(), sha: index.repo.sha, ...(opening ? { opening } : {}), ...(question ? { check: { question, ...(answer ? { answer } : {}) } } : {}),
			places: drafts.map((draft) => {
				const { inside, around, ...place } = draft;
				return { ...place, symbols: (inside.length ? inside : around.slice(0, 1)).map(nameOf), next: leadsTo(navigator, draft, drafts) };
			}),
		};
		// How a film is laid out is a good deal of code, and most conversations never make one.
		const { filmOfPlaces } = await import("./film");
		const made = filmOfPlaces(film, index);
		if (!made) throw new KeatingToolError("make_film", "The film was not made. None of those lines can be shown. Choose other places and call make_film again.", "invalid-arguments");
		const stepOf = (id: string) => `Step ${film.places.findIndex((place) => place.id === id) + 1}`;
		changed.push(...made.cut.map((id) => `${stepOf(id)} says more than ${MOST_SAID} characters, so its last sentences were left out.`), ...made.lost.map((id) => `${stepOf(id)} could not be shown and was left out.`));
		const isShown = keep(film);
		return [
			isShown ? "The film is made and is on the learner's screen, beside this chat." : "The film is made. It waits on the Films page, because the learner is in the middle of a question.",
			`“${title}”, ${clock(made.seconds)}, ${film.places.length} ${film.places.length === 1 ? "place" : "places"}. Link to it once as [film:${film.id}].`,
			...changed,
			"Say in a sentence or two what to watch for, and do not retell it. Watching does not show what stayed with them, so be ready to ask about it afterwards.",
		].join("\n");
	}, ["title", "steps"]);
}
