/**
 * Reads codebases and papers for the desktop apps, with the same code as the web app and the command line
 * (shared/codebase, shared/papers). It calls no model. The network is asked for repositories on a forge and for papers
 * at their source, and only when a learner opens one.
 *
 * An app starts it as a child of its own when a learner first looks at one of them, so that a large one never keeps the
 * lessons waiting. It speaks JSON lines like the host process (desktop/contract/host), and ends when its input does.
 * The methods are in desktop/contract/README.md, and those for papers in paper.ts. `KEATING_PAPERS` names the folder
 * for the papers. `public`, beside this program, holds what the web app would ask its server for.
 */
import { Console } from "node:console";
import { homedir, setPriority } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isMainThread } from "node:worker_threads";
import { aboutOf as repositorySummary, buildAtlas, searchCodebase, targetOf, type Atlas, type RepoRef } from "../../../shared/codebase/index.js";
import { languageName } from "../../../shared/codebase/tour.js";
import type { Help } from "../../../shared/evidence.js";
import { afterUpdate, withAnswer, withFilmWatched, withStopRead, type CodebaseProgress } from "../../../web/src/keating/codebase/progress.js";
import { blankMapQuestion } from "../../../web/src/keating/codebase/map.js";
import type { TutorStance } from "../../../web/src/keating/codebase/tutor.js";
import { readLines } from "../host/lines.js";
import type { Answer } from "../../../web/src/keating/codebase/course-answers.js";
import { course } from "./course.js";
import { about, destination, failureOf, forget, known, open, openFolder, Trouble, update, type Work } from "./desk.js";
import * as files from "./files.js";
import * as playback from "./film.js";
import type { ReadFolder } from "./folder.js";
import { serveGallery, shelf } from "./gallery.js";
import { codebaseGames, lessonGames } from "./games.js";
import { answerQuestion, learn, lookedUp, type CourseDeed, type Learnt } from "./learn.js";
import * as map from "./map.js";
import { lookUp, note } from "./note.js";
import { overview } from "./overview.js";
import { plate } from "./plate.js";
import { aboutOf, question as questionOf, questionCalled, round, start } from "./practice.js";
import { deleteCodebase, openShelf, settled } from "./shelf.js";
import { doJobs, installWorkers, runInFolder } from "./threads.js";
import { standing } from "./taught.js";
import * as tutor from "./tutor.js";

type Params = Record<string, unknown>;
type Method = (params: Params, work: Work) => unknown;

const VERSION = 1;
/** Longer files are shown up to here in the answers to `file`. */
const MOST_TEXT = 512 * 1024;
const PROGRESS_MS = 100;
/** Behind the lessons, whatever it has to read. */
const NICE = 10;

const answers = process.stdout;
const send = (message: Params) => { answers.write(`${JSON.stringify(message)}\n`); };

const text = (value: unknown, name: string): string => {
	if (typeof value !== "string") throw new Error(`${name} must be a text.`);
	return value;
};
const whole = (value: unknown): number | undefined => (typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined);
const lines = (value: unknown) => {
	const { startLine, endLine } = (value ?? {}) as { startLine?: unknown; endLine?: unknown };
	const [first, last] = [whole(startLine), whole(endLine)];
	return first && last ? { startLine: Math.min(first, last), endLine: Math.max(first, last) } : undefined;
};
const record = (value: unknown) => (value && typeof value === "object" && "stops" in value && "questions" in value ? value as CodebaseProgress : undefined);

const learner = (value: unknown): CodebaseProgress => {
	const found = record(value);
	if (!found) throw new Error("The record of the learner is missing.");
	return found;
};

/* What a folder is, for an app that shows one at a time and keeps nothing */

let folder: (ReadFolder & { atlas: Atlas; files: Map<string, string> }) | undefined;
const opened = () => {
	if (!folder) throw new Error("No codebase is open.");
	return folder;
};

const simple: Record<string, Method> = {
	async open(params, { signal }) {
		const directory = resolve(text(params.directory, "The folder").replace(/^~(?=\/|$)/, homedir()));
		let last = 0;
		const read = (await runInFolder({ kind: "folder", directory }, {
			signal, onProgress({ phase, filesDone: done, filesTotal: total }) {
				if (Date.now() - last < PROGRESS_MS) return;
				last = Date.now();
				send({ event: "progress", payload: { phase, done, total } });
			},
		}))!;
		folder = { ...read, atlas: buildAtlas(read.index), files: new Map(read.texts) };
		const { index, tour } = read;
		const { repo, stats, readme, license, entryPoints, dependencies, skipped } = index;
		return {
			directory, name: repo.name, commit: repo.committedAt && !repo.dirty ? repo.sha.slice(0, 10) : "", changed: repo.dirty === true, summary: repositorySummary(index),
			title: readme?.title ?? repo.name, licence: license?.spdx ?? "", files: stats.analysedFiles, lines: stats.lines,
			languages: stats.languages.slice(0, 5).map(({ language, lines }) => ({ name: languageName(language), lines })),
			doors: entryPoints.slice(0, 6).map(({ file, name, reason, line }) => ({ path: index.files[file]!.path, name, reason, line: line ?? 1 })),
			libraries: dependencies.slice(0, 10).map(({ name }) => name),
			left: skipped.reduce((sum, { count }) => sum + count, 0),
			tour: tour.stops.map(({ id, title, path, startLine, endLine, why, symbols }) => ({ id, title, path, startLine, endLine, why, symbols })),
		};
	},
	plate: ({ id, width, height }) => plate(opened().atlas, { id: text(id, "The place"), width, height }),
	file({ path }) {
		const { index, files, atlas } = opened();
		const at = index.files.findIndex((one) => one.path === path);
		const all = files.get(text(path, "The path"));
		if (at < 0 || all === undefined) throw new Error("This file was not read.");
		const { language, lines, summary, symbols, imports, category } = index.files[at]!;
		const place = atlas.chains[at]!.at(-2) ?? "";
		return {
			path, syntax: /\.[jt]sx$/.test(text(path, "The path")) ? text(path, "The path").slice(-3) : language ?? "", lines, category, summary: summary ?? "", place, text: all.slice(0, MOST_TEXT), cut: all.length > MOST_TEXT,
			symbols: symbols.map(({ name, kind, line, endLine, doc, parent }) => ({ name, kind, line, endLine, doc: doc ?? "", parent: parent ?? "" })),
			uses: imports.map(({ to, line, names }) => ({ path: index.files[to]!.path, line, names: names ?? [] })),
			usedBy: index.files.flatMap((one) => one.imports.filter(({ to }) => to === at).slice(0, 1).map(({ line, names }) => ({ path: one.path, line, names: names ?? [] }))),
		};
	},
	search({ query }) {
		const { index, files } = opened();
		return searchCodebase(index, text(query, "The question"), { files, limit: 20 });
	},
};

/* Every codebase a learner has, on a shelf that lasts */

let views: ReadonlySet<string> = new Set();

/** Whatever may go wrong with a forge comes back as words for the learner. */
const orFailure = (work: () => Promise<unknown>) => work().catch((error: unknown) => {
	if (error instanceof Trouble) return { failure: error.failure };
	throw error;
});
const asked = ({ sight, progress, hasMovedOn }: Params): tutor.Asked => ({ views, sight: sight as tutor.Asked["sight"], progress: record(progress), hasMovedOn: hasMovedOn === true });

const size = (value: unknown, least: number, usual: number) => (typeof value === "number" && Number.isFinite(value) ? Math.max(least, value) : usual);
const levelAsked = async (key: unknown, { id, from, width, height, unit, progress, wait }: Params): Promise<map.Asked> => ({
	id: text(id, "The place"), ...(typeof from === "string" ? { from } : {}), width: size(width, 1, 960), height: size(height, 1, 640), unit: size(unit, 0.5, 1), wait: wait === true,
	progress: record(progress) ?? about(await known(key)).emptyProgress,
});

const lasting: Record<string, Method> = {
	begin({ directory, ready, views: shown }) {
		openShelf(directory === undefined ? undefined : text(directory, "The folder"));
		serveGallery(ready === undefined ? undefined : text(ready, "The folder"));
		views = new Set(Array.isArray(shown) ? shown.map(String) : []);
		return {};
	},
	shelf: ({ progress }) => shelf(Array.isArray(progress) ? progress.flatMap((one) => record(one) ?? []) : []),
	/** Removes the copy of the code. With `all`, what the learner asked for beside it goes too; their record is with the app. */
	async forget({ key, all }) {
		const name = text(key, "The codebase");
		forget(name);
		await deleteCodebase(name, { progress: all === true });
		if (all === true) playback.forgetUnsaved(name);
		return {};
	},
	link: ({ link }) => destination(text(link, "The link")),
	open: ({ link, folder: directory }, work) => orFailure(async () => about(await (directory === undefined ? open(text(link, "The link"), work) : openFolder(text(directory, "The folder"), work)))),
	update: ({ key, progress }, work) => orFailure(async () => {
		const { study, ...rest } = await update(await known(key), record(progress), work);
		return { about: about(study), ...rest };
	}),
	about: async ({ key }) => about(await known(key)),
	async overview({ key, progress }) { const study = await known(key); return overview(study, views, (await standing(study, record(progress), Date.now())).due); },
	/** Finds or reads how it came to be. The answer comes when there is something to show; ask for the overview then. */
	async story({ key, again }) { const { story } = await known(key); await (again === true ? story.read() : story.look()); return { status: story.current().status }; },
	async tree({ key, open, path, filter }) {
		return files.tree(await known(key), Array.isArray(open) ? open.map(String) : null, typeof path === "string" ? path : undefined, typeof filter === "string" ? filter : "");
	},
	file: async ({ key, path }, { signal }) => files.file(await known(key), text(path, "The path"), signal),
	name: async ({ key, path, name, line }) => files.name(await known(key), text(path, "The path"), text(name, "The name"), whole(line) ?? 1),
	async lines({ key, path, ...range }) {
		const { startLine, endLine } = lines(range) ?? { startLine: 1, endLine: 1 };
		const study = await known(key);
		return { url: files.linesOnForge(study, text(path, "The path"), startLine, endLine), ...await tutor.quote(study, { path: text(path, "The path"), startLine, endLine }) };
	},
	note: async ({ key, path, line, looking }) => note(await known(key), text(path, "The path"), whole(line), lines(looking), views),
	/** Looks up more about why a file is as it is, and gives the note with it. */
	why: ({ key, path, line, looking, what }, { signal }) => orFailure(async () => {
		const study = await known(key);
		await lookUp(study, text(what, "The question"), text(path, "The path"), lines(looking), signal).catch((error: unknown) => {
			signal.throwIfAborted();
			throw new Trouble(study.codebase.folder ? { title: "Git could not say", message: error instanceof Error ? error.message : String(error), retry: true } : failureOf(error, targetOf(study.codebase.repo) as RepoRef));
		});
		return note(study, text(path, "The path"), whole(line), lines(looking), views);
	}),
	find: async ({ key, query, deep }, { signal }) => files.find(await known(key), text(query, "The words"), deep === true, signal),
	fill: async ({ key }, { signal }) => files.readRest(await known(key), signal),
	plate: async ({ key, id, width, height }) => plate((await known(key)).map.atlas, { id: text(id, "The place"), width, height }),
	/** One level of the map with all that is drawn on it, for a learner with this record. It is partial until the course is made; `wait` makes it. */
	map: async ({ key, ...params }) => map.level(await known(key), await levelAsked(key, params)),
	/** The same level through time, or null where the record does not say which files were changed. */
	"map.heat": async ({ key, ...params }) => map.heat(await known(key), await levelAsked(key, params)),
	"map.note": async ({ key, ...params }) => map.note(await known(key), await levelAsked(key, params), views),
	"map.why": async ({ key, id, what }) => map.why(await known(key), { id: text(id, "The place"), what: text(what, "What is asked") }),
	/** Every film there is about it, each as it looks before it plays. It is partial until the course is made; `wait` makes it. */
	films: async ({ key, progress, wait }) => playback.films(await known(key), record(progress), wait === true),
	/** One of them, ready to play: its picture, its chapters and its captions. Null when it is not here. */
	film: async ({ key, id, dark }) => playback.film(await known(key), text(id, "The film"), dark === true),
	"film.keep": async ({ key, id }) => playback.again((await known(key)).codebase.key, text(id, "The film")),
	"film.delete": async ({ key, id }) => { await playback.remove((await known(key)).codebase.key, text(id, "The film")); return {}; },
	/** The documents as the web app keeps them, for views that have their own rules in Rust or their own drawing. */
	async document({ key, name }) {
		const { codebase: { documents }, course, story } = await known(key);
		if (name === "course") return course();
		if (name === "story") return story.current().story ?? null;
		if (name === "tour" || name === "questions" || name === "updates") return documents[name];
		throw new Error("There is no such document.");
	},
	/** What the arcade can ask about it, or null. */
	games: async ({ key, progress }) => codebaseGames(await known(key), record(progress)),
	/** What stands behind the names of the views: how much is due, and how much of the course was shown. */
	standing: async ({ key, progress }) => standing(await known(key), record(progress), Date.now()),
	/** A page of the course: what stands behind `course:` in an address, or `stop/<id>`. */
	course: ({ key, at, progress }) => orFailure(async () => course(await known(key), typeof at === "string" ? at : "", record(progress), views, Date.now())),
	practice: async ({ key, progress, ...about }) => start(await known(key), learner(progress), aboutOf(about), Date.now()),
	round: async ({ key, progress, about }) => round(await known(key), learner(progress), aboutOf(about), Date.now()),
	question: async ({ key, id, progress }) => questionOf(await known(key), record(progress), text(id, "The question")),
	/** What the learner did, in the web app's own record. The app keeps the `progress` that comes back, if there is any. */
	async did({ key, progress, stop, film, moved, lookedUp: hasLookedUp, course: deed, question, answer, help, credit, helped }): Promise<Learnt> {
		const study = await known(key);
		const before = learner(progress);
		const now = Date.now();
		if (typeof stop === "string") return { progress: withStopRead(before, stop, now) };
		if (typeof film === "string") return { progress: withFilmWatched(before, film, now) };
		if (moved === true) {
			const [update] = study.codebase.documents.updates;
			return update && before.sha !== update.to ? { progress: afterUpdate(before, update, now) } : {};
		}
		if (hasLookedUp === true) return lookedUp(study, before, now);
		if (deed && typeof deed === "object") return learn(study, before, deed as CourseDeed, now);
		// A map without its names is asked for as it is drawn, so it is in no list of questions.
		const { atlas, plate: plateOf } = study.map;
		const part = typeof question === "string" && question.startsWith("map:") ? atlas.nodes.get(question === "map:." ? "" : question.slice(4)) : undefined;
		const found = part ? blankMapQuestion(atlas, plateOf(part.id)) : await questionCalled(study, before, text(question, "The question"));
		if (credit !== undefined) return { progress: withAnswer(before, found, Number(credit) || 0, now, helped === true) };
		const given = answer as Answer | undefined;
		const { credit: earned, helped: _, ...rest } = await answerQuestion(study, before, found, given?.kind === "question" ? given.response : undefined, { hintShown: false, materialVisible: false, ...(help as Partial<Help> | undefined) }, now);
		return { ...rest, told: { ...rest.told!, credit: earned } };
	},
	async "tutor.prompt"({ key, stance, ...params }) { return { text: tutor.prompt(await known(key), stance === "answer" ? "answer" : "guide" satisfies TutorStance, asked(params)) }; },
	"tutor.tools": async ({ key, ...params }) => tutor.tools(await known(key), asked(params)),
	"tutor.use": async ({ key, name, arguments: given, ...params }, { signal }) => tutor.useTool(await known(key), text(name, "The tool"), (given ?? {}) as Params, asked(params), signal),
	"tutor.arrive": async ({ key, kept }) => { const study = await known(key); return tutor.arrive(about(study).chat, study.codebase.repo.sha, typeof kept === "string" ? kept : undefined); },
	"tutor.cite": async ({ key, markdown, stays, writtenAt }) => ({ markdown: await tutor.cite(await known(key), text(markdown, "The text"), Array.isArray(stays) ? stays : [], whole(writtenAt)) }),
	"tutor.reveal": async ({ key, id, exact }) => tutor.reveal(await known(key), text(id, "The quote"), text(exact, "The words")),
	"tutor.starters": async ({ key, view }) => tutor.starters(await known(key), String(view), views),
};

/* Papers, which are read by code of their own when the first is asked for */

type Papers = ReturnType<typeof import("./paper.js").paperMethods>;
let papers: Promise<Papers> | undefined;
const paperMethods = () => papers ??= import("./paper.js").then(({ paperMethods }) => paperMethods({
	folder: process.env.KEATING_PAPERS ?? "",
	bundled: join(dirname(fileURLToPath(import.meta.url)), "public"),
	tell: (event, payload) => send({ event, payload }),
}));
const ofPaper = async (name: string): Promise<Method | undefined> => {
	const known = await paperMethods();
	return Object.hasOwn(known, name) ? known[name] : undefined;
};

const methods = new Map<string, Method>([...Object.entries(simple), ["games.lesson", ({ messages }) => lessonGames(messages)], ...Object.entries(lasting).map(([name, method]) => [`code.${name}`, method] as const)]);

/** Jobs that can be stopped, by the name that the app gave them. */
const running = new Map<string, AbortController>();

async function answer({ method: name, params = {} }: { method?: unknown; params?: Params }): Promise<unknown> {
	if (name === "stop") { running.get(String(params.job))?.abort(); return {}; }
	const method = typeof name !== "string" ? undefined : name.startsWith("paper.") ? await ofPaper(name.slice(6)) : methods.get(name);
	if (!method) throw new Error("The reader has no such method.");
	const stop = new AbortController();
	const job = typeof params.job === "string" ? params.job : undefined;
	if (job) running.set(job, stop);
	let last = 0;
	const tell: Work["tell"] = (stage) => {
		if (!job || stop.signal.aborted || (Date.now() - last < PROGRESS_MS && stage.steps.some(({ done, total }) => done !== undefined && done < total!))) return;
		last = Date.now();
		send({ event: "code.progress", payload: { job, stage } });
	};
	try {
		return await method(params, { signal: stop.signal, tell });
	} catch (error) {
		if (stop.signal.aborted) return { stopped: true };
		throw error;
	} finally { if (job) running.delete(job); }
}

/** What was changed last is written down before the program ends. */
const leave = () => { void settled().finally(() => process.exit(0)); };

if (isMainThread) {
	// Whatever a library prints must not be mistaken for an answer.
	globalThis.console = new Console(process.stderr, process.stderr);
	try { setPriority(NICE); } catch { /* It is only polite. */ }
	installWorkers();
	readLines(process.stdin, (line) => {
		void (async () => {
			let id: unknown = null;
			try {
				const request = JSON.parse(line) as { id?: unknown; method?: unknown; params?: Params };
				id = request.id ?? null;
				if (request.method === "close") { await settled(); send({ id, ok: true, result: {} }); return leave(); }
				send({ id, ok: true, result: await answer(request) ?? null });
			} catch (error) {
				send({ id, ok: false, error: { message: error instanceof Error ? error.message : String(error) } });
			}
		})();
	}, leave);
	send({ event: "host.ready", payload: { version: VERSION } });
} else void doJobs();
