/**
 * The first page of a codebase: what it is and why it exists, how it came to be this way, who makes it, and where it
 * is going. The order and the words are those of `web/src/components/codebase/story`.
 */
import { FORGES, isForge, stepStart, type CodebaseStory, type RepoIdentity, type StoryEra, type StoryFoundation, type StoryMoment, type StoryMomentKind, type StoryPerson, type StoryQuote, type StoryReason } from "../../../shared/codebase/index.js";
import { ago, languageName, plural } from "../../../web/src/components/codebase/labels.js";
import { sentence, stretch, TRENDS } from "../../../web/src/components/codebase/story/words.js";
import { chapterAt, isFromNotes, lookup, momentsIn, partOf, partsChanged, people, peopleAround, peopleIn, placeOf, rolesOf, stepName, streamsOf, ticksOf, unplaced, type Stream } from "../../../web/src/keating/codebase/story.js";
import { askFor, code, codeAt, link, listed, partAt, plain, some, spans, web, written, type Action, type Block, type Row } from "./blocks.js";
import type { Study } from "./desk.js";

const KINDS: Record<StoryMomentKind, { name: string; glyph: string }> = {
	beginning: { name: "Beginning", glyph: "flag" }, decision: { name: "Decision", glyph: "fork" }, release: { name: "Release", glyph: "send" },
	rewrite: { name: "Rewrite", glyph: "refresh" }, incident: { name: "Something broke", glyph: "alert" }, undo: { name: "Taken back", glyph: "undo" },
	ability: { name: "Something new", glyph: "sprout" }, fix: { name: "Mended", glyph: "tool" }, change: { name: "Change", glyph: "compare" },
};
const WENT_WRONG: ReadonlySet<string> = new Set(["incident", "undo"]);
const PLAYED = [["raised", "Raised by"], ["made", "Made by"], ["reviewed", "Reviewed by"], ["discussed", "Discussed with"]] as const;
const PUBLISHED: Record<StoryFoundation["kind"], string> = { paper: "Paper", standard: "Standard", article: "Article" };
const SCHEMES: Record<string, string> = { arxiv: "arXiv", doi: "DOI", rfc: "RFC", pep: "PEP", acl: "ACL", openreview: "OpenReview" };
const nameOfWork = (id: string) => (/^https?:/.test(id) ? new URL(id).hostname.replace(/^www\./, "") : id.replace(/^(\w+):/, (_, scheme: string) => `${SCHEMES[scheme] ?? scheme} `));
const FILES = 5;
/** With less of the record than this known file by file, the parts would be specks at the end of it. */
const LEAST_KNOWN = 0.25;
/** So many labels fit along the time line of a small window, and of a large one. */
const ROOMS = [4, 6, 8, 10, 13, 16];

/** Words for what a story refers to. `views` are those the app has, for everything that leads to one. */
export function teller({ navigator, codebase: { repo } }: Study, story: CodebaseStory, views: ReadonlySet<string>, now: number) {
	const { source, person } = lookup(story);
	const name = (one: StoryPerson) => {
		const address = web(one.url);
		return `${address ? link(plain(one.name), address) : plain(one.name)}${one.kind === "agent" ? " (AI)" : ""}`;
	};
	const names = (ids: readonly string[]) => listed(ids.flatMap((id) => { const found = person(id); return found ? [name(found)] : []; }));
	const parts = (paths: readonly string[]) => listed(paths.map((path) => link(path === "." ? "the top folder" : code(path), partAt(path))));
	/** A sentence of Keating's, in which a name between backticks that is a file leads to it. */
	const prose = (text: string) => text.split(/(`[^`]+`)/).map((part) => {
		if (!part.startsWith("`") || part.length < 3) return plain(part);
		const inner = part.slice(1, -1);
		const file = inner.replace(/\(.*\)$/, "");
		return navigator.file(file) ? link(code(inner), codeAt({ path: file })) : code(inner);
	}).join("");
	const quote = (words: StoryQuote): Block[] => {
		const from = source(words.source);
		if (!from) return [];
		const { citation } = from;
		// The heading of a README is the name of the project, which is no help under words about it.
		const title = citation && /(?:^|\/)readme[^/]*$/i.test(citation.path) ? "README" : from.title;
		const by = from.by ? person(from.by)?.name : undefined;
		const go = citation ? codeAt(citation) : web(from.url);
		return [{ t: "quote", md: written(words.text), title, ...(by ? { by } : {}), ...(go ? { go } : {}), ...(from.date ? { date: ago(from.date, now) } : {}) }];
	};
	const because = (reason: StoryReason): Block[] => [
		{ t: "text", md: `${prose(reason.text)}${reason.basis === "inferred" ? " *Keating’s guess*" : ""}` }, ...reason.quotes.flatMap(quote),
	];
	/** The short form: the words that say so, or what Keating reads in them. */
	const why = (reason: StoryReason) => reason.quotes[0] ? `“${written(reason.quotes[0].text)}”` : `${prose(reason.text)}${reason.basis === "inferred" ? " *Keating’s guess*" : ""}`;
	/** A line out of the record: a change is walked through here where the app can, and anything else read where it was written. */
	const entry = (id: string): Row[] => {
		const found = source(id);
		if (!found) return [];
		const go = views.has("changes") && isForge(repo.kind) ? reviewAt(found.id, repo.kind) ?? web(found.url) : web(found.url);
		return [{ md: spans(found.title), ...(found.date ? { note: ago(found.date, now) } : {}), ...(go ? { go } : {}) }];
	};
	return { source, person, name, names, parts, prose, quote, because, why, entry };
}

function reviewAt(id: string, _forge: RepoIdentity["kind"]): string | undefined {
	return /^(?:pull|commit):.+$/.test(id) ? `review:${id}` : undefined;
}

type Told = ReturnType<typeof teller>;

function momentOf(told: Told, study: Study, moment: StoryMoment, boxes: ReadonlySet<string>, views: ReadonlySet<string>) {
	const { kind, title, date, problem, reasons, turnedDown, modules, paths, change } = moment;
	const known = paths.filter((path) => study.navigator.file(path)).slice(0, FILES);
	const original = web(told.source(moment.sources[0] ?? "")?.url);
	const played = PLAYED.flatMap(([part, words]) => { const ids = moment.people.filter((entry) => entry.part === part).map((entry) => entry.person); return ids.length ? [`${words} ${told.names(ids)}.`] : []; });
	const heading = reasons.every(({ basis }) => basis === "inferred") ? "Why, as far as anyone can tell" : isFromNotes(moment.id) ? "What its notes say" : "Why it was done";
	const walk = change && views.has("changes") ? `review:${"commit" in change ? `commit:${change.commit}` : `pull:${change.pull}`}` : undefined;
	return {
		id: moment.id, title, kind: KINDS[kind].name, glyph: KINDS[kind].glyph, day: sentence.day(date), isWrong: WENT_WRONG.has(kind), boxes: [...boxes], short: reasons[0] ? told.why(reasons[0]) : "",
		body: some<Block>(
			problem && [{ t: "title", md: "The problem" }, ...told.quote(problem)],
			reasons.length > 0 && [{ t: "title", md: heading }, ...reasons.flatMap(told.because)],
			turnedDown.length > 0 && [{ t: "title", md: "What was turned down" }, ...turnedDown.flatMap(told.quote)],
			(modules.length > 0 || known.length > 0) && [{ t: "title", md: "What it changed" },
				...some<Block>(modules.length > 0 && { t: "text", md: `Mostly ${told.parts(modules)}.` }, known.length > 0 && { t: "links", rows: known.map((path) => ({ md: code(path), go: codeAt({ path }) })) })],
			played.length > 0 && { t: "text", tone: "soft", md: played.join(" ") },
			{ t: "actions", actions: some<Action>(
				walk && { label: "Walk through the change", glyph: "right", kind: "primary", go: walk },
				{ label: "Ask about it", glyph: "message", kind: "ghost", go: askFor(`Why was this done: “${title}”? What was the problem, and what else could they have done?`) },
				original && { label: "Read the original", glyph: "ext", kind: "ghost", go: original },
			) },
		),
	};
}

/** The same numbers as text: a column for each year, or for each month of a short history. */
function numbers({ pulse }: CodebaseStory, streams: readonly Stream[]): Block {
	const name = new Intl.DateTimeFormat(undefined, { ...(pulse.step === "week" ? { month: "short" } : {}), year: "numeric", timeZone: "UTC" });
	const columns = [...new Set(pulse.all.map((_, step) => name.format(stepStart(pulse, step))))];
	/** Undefined for a time in which nobody read which files changed. */
	const sums = ({ box, counts }: Stream) => {
		const by = new Map<string, number | undefined>(columns.map((column) => [column, undefined]));
		counts.forEach((count, step) => { if (box === null || step >= (pulse.filesFrom ?? 0)) { const column = name.format(stepStart(pulse, step)); by.set(column, (by.get(column) ?? 0) + count); } });
		return [...by.values()].map((count) => count === undefined ? "not read" : count ? count.toLocaleString() : "–");
	};
	return { t: "table", head: ["Part", ...columns, "All"], rows: streams.map((stream) => [stream.name, ...sums(stream), stream.total.toLocaleString()]) };
}

function timeOf(study: Study, story: CodebaseStory, told: Told, boxes: ReadonlyMap<string, ReadonlySet<string>>) {
	const { map: { atlas } } = study;
	const { pulse, eras, moments } = story;
	const steps = pulse.all.length;
	const all = streamsOf(atlas, story);
	if (!all.length) return null;
	const known = pulse.filesFrom ?? 0;
	const isBrief = (steps - known) / steps < LEAST_KNOWN;
	const place = (era: StoryEra, index: number) => (index ? placeOf(pulse, era.from) : 0);
	const flow = ({ box, name, counts, from, total }: Stream) => ({ box, name, counts, from, total });
	return {
		steps, step: pulse.step, known: known > 0 && !isBrief ? known : 0, isBrief,
		most: Math.max(1, ...(isBrief ? all.filter(({ box }) => box === null) : all).flatMap(({ counts }) => counts)),
		streams: (isBrief ? all.filter(({ box }) => box === null) : all).map(flow),
		/** Where the latest work went, for a record that names the changed files only in its latest part. */
		lately: isBrief && all.length > 1 ? { title: `Part by part since ${sentence.day(new Date(stepStart(pulse, known)).toISOString())}`, streams: all.filter(({ box }) => box !== null).sort((a, b) => b.total - a.total).map(flow) } : null,
		eras: eras.map((era, index) => ({ id: era.id, title: era.title, when: stretch(era.from, era.to), from: place(era, index), to: index === eras.length - 1 ? steps : placeOf(pulse, era.to) })),
		pins: moments.map((moment) => ({ id: moment.id, place: placeOf(pulse, moment.date), isWrong: WENT_WRONG.has(moment.kind), boxes: [...boxes.get(moment.id)!] })),
		ticks: ROOMS.map((room) => ({ room, marks: ticksOf(pulse, room) })),
		names: pulse.all.map((commits, step) => ({ name: sentence.capital(stepName(pulse, step)), commits: plural(commits, "commit"), era: eras.indexOf(chapterAt(story, stepStart(pulse, step + 1) - 1)!) })),
		/** What is said about a part while it is followed. */
		followed: Object.fromEntries(all.flatMap(({ box }) => box === null ? [] : [[box, following(study, story, told, box)]])),
		numbers: numbers(story, all),
	};
}

function following({ map: { atlas } }: Study, story: CodebaseStory, told: Told, box: string): Block[] {
	const node = atlas.nodes.get(box)!;
	const familiar = peopleIn(atlas, story, box);
	const moments = momentsIn(atlas, story, box).length;
	const moving = story.direction.parts.find((part) => partOf(atlas, part.module) === box);
	return [
		{ t: "text", md: `**${plain(node.name)}** ${node.purpose ? told.prose(node.purpose) : ""}` },
		{ t: "text", tone: "soft", md: [moving && told.prose(moving.text), familiar.length > 0 && `Known by ${told.names(familiar.map(({ id }) => id))}.`, moments > 0 ? `${plural(moments, "turning point")} below changed it.` : "No turning point below changed it."].filter(Boolean).join(" ") },
		{ t: "actions", actions: [
			{ label: "See this part", glyph: "folder", go: partAt(box) },
			{ label: "Ask about it", glyph: "message", kind: "ghost", go: askFor(`How did \`${node.name}\` come to be the way it is? What was it trying to solve, and what changed along the way?`) },
		] },
	];
}

function person(told: Told, story: CodebaseStory, one: StoryPerson, now: number, isEarlier = false): Block[] {
	const roles = listed(rolesOf(story, one));
	return some<Block>(
		{ t: "text", md: `**${told.name(one)}**${roles ? ` ${roles}` : ""}.${one.areas.length ? ` ${isEarlier ? "Worked on" : "Knows"} ${told.parts(one.areas)}.` : ""}` },
		one.since && { t: "text", tone: "faint", md: `${story.coverage.complete ? "Here since" : "In the record since"} ${sentence.month(one.since)}${one.latest ? `, last seen ${ago(one.latest, now)}` : ""}` },
	);
}

function who(told: Told, story: CodebaseStory, now: number): Block[] {
	const { around, earlier } = peopleAround(story);
	const helpers = (kind: StoryPerson["kind"]) => story.people.filter((one) => one.kind === kind).map(({ id }) => id);
	const [agents, bots] = [helpers("agent"), helpers("bot")];
	const accounts = unplaced(story).map(({ id }) => id);
	const before: Block = { t: "list", items: earlier.map((one) => person(told, story, one, now, true)) };
	return some<Block>(
		around.length > 0 && { t: "list", items: around.map((one) => person(told, story, one, now)) },
		earlier.length > 0 && (around.length ? { t: "fold", title: `${earlier.length} who worked on it before`, blocks: [before] } : before),
		accounts.length > 0 && { t: "text", tone: "soft", md: `No commit names ${accounts.length > 1 ? "these accounts, so each" : "this account, so it"} may belong to someone who is listed here under another name: ${told.names(accounts)}.` },
		agents.length > 0 && { t: "text", tone: "soft", md: `Some of it was written with AI coding agents, which commits name as authors or co-authors: ${told.names(agents)}.` },
		bots.length > 0 && { t: "text", tone: "soft", md: `Automated accounts keep parts of it up to date: ${told.names(bots)}.` },
	);
}

function happening({ navigator: { index } }: Study, told: Told, { threads, direction, pulse }: CodebaseStory, now: number): Block[] {
	const counts = new Map(index.modules.map(({ path }, position) => [path, pulse.modules[position]]));
	return some<Block>(
		threads.length > 0 && { t: "list", items: threads.map((thread) => some<Block>(
			{ t: "title", md: spans(thread.title), level: 3 },
			{ t: "text", tone: "when", md: thread.open ? `Going on since ${sentence.month(thread.from)}, last change ${ago(thread.to, now)}` : `Finished ${ago(thread.to, now)}` },
			thread.reasons.slice(0, 2).flatMap(told.because),
			(thread.people.length > 0 || thread.modules.length > 0) && { t: "text", tone: "soft", md: `${thread.people.length ? told.names(thread.people) : ""}${thread.modules.length ? `${thread.people.length ? ", in " : "In "}${told.parts(thread.modules)}` : ""}.` },
			thread.changes.length > 0 && { t: "fold", title: plural(thread.changes.length, "change"), blocks: [{ t: "links", rows: thread.changes.flatMap(told.entry) }] },
		)) },
		direction.parts.map(({ module, trend, text }): Block => ({ t: "spark", name: module, go: partAt(module), counts: [...counts.get(module) ?? []], md: `**${TRENDS[trend]}.** ${told.prose(text)}` })),
	);
}

function foundations(told: Told, story: CodebaseStory): Block[] {
	return [{ t: "list", items: story.foundations.map((entry) => some<Block>(
		{ t: "text", tone: "when", md: plain(`${PUBLISHED[entry.kind]} · ${nameOfWork(entry.id)}`) },
		{ t: "title", level: 3, md: web(entry.url) ? link(plain(entry.title ?? nameOfWork(entry.id)), web(entry.url)!) : plain(entry.title ?? nameOfWork(entry.id)) },
		entry.words && { t: "text", tone: "soft", md: spans(entry.words) },
		entry.citations.length > 0 && { t: "links", rows: entry.citations.map((citation) => ({ md: code(`${citation.path}:${citation.startLine}`), go: codeAt(citation) })) },
	)) }];
}

function joining({ navigator }: Study, told: Told, { takingPart: { guide, conduct, decisions, owners, firstIssues } }: CodebaseStory): Block[] {
	const file = (path: string, words: string) => (navigator.file(path) ? link(words, codeAt({ path })) : code(path));
	return some<Block>(
		(guide || conduct) && { t: "text", md: [guide && `Read ${file(guide, "the contributing guide")} before you change anything.`, conduct && `${guide ? "People here have agreed to" : "Read"} ${file(conduct, "a code of conduct")}.`].filter(Boolean).join(" ") },
		decisions && [{ t: "title", md: "How decisions are made" }, ...told.quote(decisions)],
		owners.length > 0 && [{ t: "title", md: "Who looks after what" }, { t: "facts", rows: owners.map((entry) => ({ name: entry.paths, md: told.names(entry.people) })) }],
		firstIssues.length > 0 && [{ t: "title", md: "Good to begin with" }, { t: "links", rows: firstIssues.flatMap(told.entry) }],
	);
}

/** Where the reading of its history stands, when there is none to show. */
function unread(study: Study): Block[] {
	const { story, codebase: { repo, folder } } = study;
	const state = story.current();
	const { name, changes } = FORGES[isForge(repo.kind) ? repo.kind : "github"];
	const read = (label: string, glyph: string): Block[] => story.canRead ? [{ t: "actions", actions: [{ label, glyph, kind: "primary", go: "story:read" }] }] : [];
	if (state.status === "failed") return [{ t: "text", tone: "alert", md: `**${plain(state.failure.title)}.** ${plain(state.failure.message)}` }, ...read("Try again", "refresh")];
	if (state.status !== "unread") return [];
	return [{ t: "text", md: state.why ? plain(state.why) : `Keating can read who changed this code, what they were trying to solve and what they decided, from its commits${folder ? "" : `, issues and ${changes} on ${name}`}.` }, ...(state.why && folder ? [] : read("Read its history", "clock"))];
}

function coverage({ story, codebase: { repo } }: Study, { coverage: { commits, issues, pulls, complete, from, to, gaps }, readAt }: CodebaseStory, now: number): Block[] {
	const { change, changes } = FORGES[isForge(repo.kind) ? repo.kind : "github"];
	const read = [plural(commits, "commit"), pulls && plural(pulls, change, changes), issues && plural(issues, "issue")].filter(Boolean) as string[];
	const state = story.current();
	return some<Block>(
		{ t: "text", tone: "faint", md: `${plain(`Read from ${listed(read)}${from && to ? `, ${sentence.month(from)} to ${sentence.month(to)}` : ""}${complete ? ", back to the first" : ""}. Put together ${ago(readAt, now)}.`)}${story.canRead ? ` ${link("Read it again", "story:read")}` : ""}` },
		state.status === "failed" && { t: "text", tone: "alert", md: plain(`It could not be read again, so this is what was read before. ${state.failure.title}. ${state.failure.message}`) },
		gaps.length > 0 && { t: "fold", title: "What is missing", blocks: gaps.map((gap): Block => ({ t: "text", tone: "soft", md: plain(gap) })) },
	);
}

export function overview(study: Study, views: ReadonlySet<string>, due: number, now = Date.now()) {
	const { codebase, navigator: { index }, map: { atlas } } = study;
	const { story, status } = study.story.current();
	const told = story && teller(study, story, views, now);
	const says = codebase.description ?? index.readme?.summary;
	const boxes = new Map(story?.moments.map((moment) => [moment.id, partsChanged(atlas, moment)]));
	const [first, ...others] = story?.purpose ?? [];
	const head = {
		eyebrow: [codebase.languages.slice(0, 2).map(languageName).join(" and "), plural(codebase.files, "file"), `${codebase.lines.toLocaleString()} lines`, index.license?.spdx].filter(Boolean).join(" · "),
		title: index.readme?.title || codebase.repo.name, says: says ? spans(says) : "",
		actions: some<Action>(
			views.has("course") && { label: "Start the course", glyph: "route", kind: "primary", go: "view:course" },
			views.has("map") && { label: "Explore the map", glyph: "shapes", go: "view:map" },
			views.has("practice") && (due > 0 ? { label: `${plural(due, "answer is", "answers are")} due again`, glyph: "quiz", go: "view:practice" } : { label: "Test yourself", glyph: "quiz", kind: "ghost", go: "view:practice" }),
			{ label: "Look through the files", glyph: "folder", ...(views.has("course") ? { kind: "ghost" as const } : { kind: "primary" as const }), go: "view:files" },
			{ label: "Ask about it", glyph: "message", kind: "ghost", go: askFor("What is this project, and how is it put together?") },
		),
	};
	if (!story || !told) return { ...head, status, purpose: [], unread: unread(study), sections: [{ id: "what", name: "What it is", glyph: "book", blocks: [] }, { id: "time", name: "How it got here", glyph: "clock", blocks: [] }] };
	const section = (id: string, name: string, glyph: string, blocks: Block[], note?: string) => blocks.length ? [{ id, name, glyph, blocks, ...(note ? { note } : {}) }] : [];
	const { direction, foundations: works, takingPart } = story;
	return {
		...head, status, unread: [],
		purpose: some<Block>(first && told.quote(first), others.flatMap(told.quote)),
		time: timeOf(study, story, told, boxes),
		eras: story.eras.map((era, index) => ({
			id: era.id, title: era.title, when: stretch(era.from, era.to), says: era.summary ? told.prose(era.summary) : "", moments: era.moments.filter((id) => boxes.has(id)),
			beside: some<Block>(
				{ t: "facts", rows: some<{ name: string; md: string }>(
					era.busiest.length > 0 && { name: "Most of the work", md: told.parts(era.busiest) }, era.appeared.length > 0 && { name: "Appeared", md: told.parts(era.appeared) },
					era.removed.length > 0 && { name: "Went away", md: era.removed.map(code).join(", ") }, era.joined.length > 0 && { name: "First came along", md: told.names(era.joined) },
				) },
				{ t: "actions", actions: [{ label: "Ask about this chapter", glyph: "message", kind: "ghost", go: askFor(`Tell me about chapter ${index + 1} of this repository, “${era.title}” (${stretch(era.from, era.to)}). What were they trying to do, what got in their way, and what came of it?`) }] },
			),
		})),
		moments: story.moments.map((moment) => momentOf(told, study, moment, boxes.get(moment.id)!, views)),
		coverage: coverage(study, story, now),
		sections: [
			{ id: "what", name: "What it is", glyph: "book", blocks: [] }, { id: "time", name: "How it got here", glyph: "clock", blocks: [] },
			...section("who", "Who makes it", "people", people(story).length ? who(told, story, now) : []),
			...section("now", "What is happening now", "trend", happening(study, told, story, now)),
			...section("next", "What comes next", "flag", some<Block>(direction.planned.flatMap(told.quote), direction.wanted.length > 0 && [{ t: "title", md: "What people ask for most" }, { t: "links", rows: direction.wanted.flatMap(told.entry) }])),
			...section("ground", "What it rests on", "layers", works.length ? foundations(told, story) : [], "Papers, standards and articles that the code or its documents refer to, with the lines that do."),
			...section("join", "Joining in", "hand", Object.values(takingPart).some((entry) => (Array.isArray(entry) ? entry.length : entry)) ? joining(study, told, story) : []),
		],
	};
}
