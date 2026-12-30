/**
 * What is known about one file: what it is for, why it is there, what is in it and what it is connected to. The words
 * and their order are those of `FileNote`, `PartStory` and `WhyNote` in the web app.
 */
import {
	asShown, changeName, FORGES, isForge, isSilent, isTold, shortNumber, silenceOf, whatWasSaid,
	type IndexedFile, type LocatedRepo, type StorySource, type SymbolKind, type ToldChange, type WhyChange,
} from "../../../shared/codebase/index.js";
import type { WhyAnswer } from "../../../src/core/codebase-why.js";
import { ago, languageName, plural } from "../../../web/src/components/codebase/labels.js";
import { heatOf, stretchName } from "../../../web/src/keating/codebase/heat.js";
import { unlinkedWords, type CodeHistory, type LineChange, type Lines } from "../../../web/src/keating/codebase/history.js";
import { outline, type FileUse, type OutlineNode } from "../../../web/src/keating/codebase/navigate.js";
import { stepName, storyOfPart } from "../../../web/src/keating/codebase/story.js";
import { code, codeAt, link, listed, partAt, placeAt, plain, some, spans, web, written, type Block, type Row } from "./blocks.js";
import type { Study } from "./desk.js";
import { teller } from "./overview.js";
import { runInFolder } from "./threads.js";

const MARKS: Partial<Record<SymbolKind, string>> = { function: "ƒ", method: "ƒ", class: "C", interface: "I", struct: "S", enum: "E", trait: "T", type: "T", constant: "=", variable: "=", module: "M", macro: "!", heading: "#" };
/** Longer lists open on request, so a file everything uses does not push the rest away. */
const SHOWN = 6;
/** Changes that are told in full before the rest is asked for. */
const TOLD = 3;
const GUESS = "*Keating’s guess*";

const spread = (ranges: readonly Lines[]) => {
	const named = ranges.map(({ startLine, endLine }) => endLine > startLine ? `${startLine} to ${endLine}` : String(startLine));
	return `${ranges.length === 1 && ranges[0]!.startLine === ranges[0]!.endLine ? "line" : "lines"} ${listed(named)}`;
};
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const proposalOn = ({ kind }: Pick<LocatedRepo, "kind">) => isForge(kind) ? FORGES[kind].change : "pull request";
export const folded = (rows: Row[], most: number): Block[] => some<Block>(rows.length > 0 && { t: "links", rows: rows.slice(0, most) }, rows.length > most && { t: "fold", title: `${rows.length - most} more`, blocks: [{ t: "links", rows: rows.slice(most) }] });

function connected(title: string, uses: readonly FileUse[]): Block[] {
	return uses.length ? [{ t: "title", md: title, count: uses.length.toLocaleString() }, ...folded(uses.map(({ path, names }) => ({ md: code(path), ...(names.length ? { note: names.join(", ") } : {}), go: codeAt({ path }) })), SHOWN)] : [];
}

function declared(path: string, nodes: readonly OutlineNode[], line: number | undefined, depth = 0): Extract<Block, { t: "outline" }>["rows"] {
	return nodes.flatMap(({ symbol, children }) => [{
		mark: MARKS[symbol.kind] ?? "·", kind: symbol.kind, name: symbol.name, line: symbol.line, depth, go: codeAt({ path, startLine: symbol.line, endLine: symbol.endLine }),
		...(symbol.doc ?? symbol.signature ? { tip: symbol.doc ?? symbol.signature } : {}), ...(symbol.line === line ? { here: true } : {}),
	}, ...declared(path, children, line, depth + 1)]);
}

/* Why it is there, told by the forge */

/** A quote that knows whether its sentence began before it or goes on after it. */
type Cut = Parameters<typeof asShown>[0];

function sourceName({ kind, id, title }: StorySource, quotes: readonly Cut[]): string {
	const name = id.slice(id.indexOf(":") + 1);
	if (kind === "commit") return `commit ${name.slice(0, 7)}`;
	if (kind === "pull") return shortNumber(name);
	return kind === "issue" && quotes.some(({ text }) => title.includes(text)) ? `issue ${shortNumber(name)}` : title;
}

interface Teller { history: CodeHistory; repo: LocatedRepo; path: string; now: number; review: boolean }

function voices(change: WhyChange, { repo, now }: Teller, known: string): Block[] {
	const quote = (words: Cut, source: StorySource, quotes: readonly Cut[] = [words]): Block => {
		const isKnown = source.id === known;
		const go = web(source.url);
		return { t: "quote", md: written(asShown(words)), title: sourceName(source, quotes), ...(go ? { go } : {}), ...(!isKnown && source.by ? { by: source.by } : {}), ...(!isKnown && source.date ? { date: ago(source.date, now) } : {}) };
	};
	const { sources, turnedDown, reasons } = change;
	const guess = reasons.find(({ basis }) => basis === "inferred");
	return some<Block>(
		whatWasSaid(change, { proposal: proposalOn(repo) }).flatMap(({ label, quotes, source }): Block[] => [{ t: "text", tone: "when", md: plain(label) }, ...quotes.map((words) => quote(words, source, quotes))]),
		turnedDown.length > 0 && [{ t: "text", tone: "when", md: "What was turned down" }, ...turnedDown.flatMap((words) => { const source = sources.find(({ id }) => id === words.source); return source ? [quote(words, source)] : []; })],
		guess && { t: "text", md: `${spans(guess.text)} ${GUESS}` },
	);
}

const titleOfChange = ({ commit, title }: WhyChange, { review }: Teller) => {
	const go = review ? `review:commit:${commit.sha}` : web(commit.url);
	return go ? link(spans(title), go) : spans(title);
};

function changed({ change, askedWith, lines, path }: ToldChange & { lines?: readonly Lines[]; path?: string }, telling: Teller): Block[] {
	const { history, repo, now } = telling;
	const { commit, by, also } = change;
	const talk = history.discussion(commit.sha);
	const linked = talk && [talk.pull, ...talk.issues].filter((one) => one !== null);
	const pull = history.pullNamedBy(commit);
	return some<Block>(
		{ t: "title", md: titleOfChange(change, telling), level: 5 },
		{ t: "text", tone: "faint", md: `${by ? `${plain(by)}, ` : ""}${ago(commit.date, now)}${lines?.length ? `, ${spread(lines)}` : ""}` },
		path && change.path && change.path !== path && { t: "text", tone: "faint", md: `The file was called ${code(change.path)} then.` },
		voices(change, telling, `commit:${commit.sha}`),
		askedWith && { t: "text", tone: "faint", md: `It was made for the same request as “${spans(askedWith)}”.` },
		also.length > 0 && { t: "text", tone: "faint", md: `The same request led to ${plural(also.length, "other change")} to this file.` },
		!askedWith && isSilent(change) && { t: "text", tone: "soft", md: plain(silenceOf(change, { discussion: talk, proposal: proposalOn(repo) })) },
		!talk ? { t: "text", md: link(pull ? plain(`See what ${changeName(repo.kind, { pull })} says`) : "See what was said about it", `why:discussion:${commit.sha}`) }
			: linked!.length ? { t: "links", rows: linked!.map(({ kind, number, url, comments }) => ({ md: plain(capital(kind === "pull" ? changeName(repo.kind, { pull: number }) : `issue ${shortNumber(number)}`)), ...(comments ? { note: plural(comments, "comment") } : {}), ...(web(url) ? { go: web(url)! } : {}) })) }
				: { t: "text", tone: "faint", md: plain(unlinkedWords(repo, proposalOn(repo))) },
	);
}

function changes(all: ReadonlyArray<ToldChange & { lines?: readonly Lines[] }>, telling: Teller, few = 0): Block[] {
	const says = ({ change, askedWith }: ToldChange) => all.length <= few || askedWith !== undefined || isTold(change);
	const [told, silent] = [all.filter(says), all.filter((change) => !says(change))];
	const list = (some: typeof told): Block => ({ t: "list", items: some.map((one) => changed(one, telling)) });
	return some<Block>(
		told.length > 0 ? list(told.slice(0, TOLD)) : { t: "text", tone: "soft", md: `Keating found no reason in what was written about ${silent.length > 1 ? "these" : "this one"}.` },
		told.length > TOLD && { t: "fold", title: `${told.length - TOLD} more with a reason`, blocks: [list(told.slice(TOLD))] },
		silent.length > 0 && { t: "fold", title: plural(silent.length, told.length ? "other change" : "change"), blocks: [{ t: "links", rows: silent.map(({ change }) => {
			const go = telling.review ? `review:commit:${change.commit.sha}` : web(change.commit.url);
			return { md: spans(change.title), note: ago(change.commit.date, telling.now), ...(go ? { go } : {}) };
		}) }] },
	);
}

const ask = (label: string, what: string): Block => ({ t: "actions", actions: [{ label, glyph: "help", go: `why:${what}` }] });
const more = (label: string, what: string): Block => ({ t: "text", md: link(label, `why:${what}`) });

function whyFile(telling: Teller): Block[] {
	const { history, path, now } = telling;
	const known = history.file(path);
	if (!known) return [ask("Why is this file here?", "file")];
	const { first, mayBeOlder, renamed, times, unread } = known;
	return some<Block>(
		{ t: "title", md: "Why this file is here" }, first && { t: "list", items: [changed({ change: first, path }, telling)] },
		renamed && { t: "text", tone: "faint", md: `It got the name it has now ${ago(renamed.commit.date, now)}: ${titleOfChange(renamed, telling)}` },
		first && !times && !unread && { t: "text", tone: "faint", md: "It has not changed since." },
		(!first || mayBeOlder) && more(first ? "See whether it had another name before" : "Find the change it came with", "first"),
	);
}

/** What the lines are called: by the name they define, when they are the whole of it. */
function called(file: IndexedFile, { startLine, endLine }: Lines): { name: string; isMany: boolean } {
	const symbol = file.symbols.find(({ line, endLine: end }) => line === startLine && end === endLine);
	return symbol ? { name: code(symbol.name), isMany: false } : { name: spread([{ startLine, endLine }]), isMany: endLine > startLine };
}

function whyLines(file: IndexedFile, lines: Lines, telling: Teller): Block[] {
	const { history, path } = telling;
	const known = history.lines(path, lines);
	const { name, isMany } = known?.name === undefined ? called(file, lines) : { name: code(known.name), isMany: false };
	if (!known) return [ask(`Why ${isMany ? "are" : "is"} ${name.replaceAll("`", "")} here?`, "lines"), ...whyFile(telling)];
	const { first, since, before, older, unsure } = known;
	const isDeclared = first !== undefined;
	const beginning = history.file(path)?.first?.commit.sha;
	/** The reason for this one is the one for the file. */
	const isFiles = ({ change, began }: LineChange) => began && change.commit.sha === beginning;
	const isFromFile = first ? isFiles(first) : false;
	const wrote = isDeclared ? before : since;
	const came = wrote.find(isFiles);
	const others = wrote.filter((change) => change !== came);
	const isWhole = !isDeclared && since.length === 1 && !older.length;
	const list = (all: readonly LineChange[]) => changes(all.map(({ change, lines: own, askedWith }) => ({ change, askedWith, ...(isWhole ? {} : { lines: own }) }) as ToldChange & { lines?: Lines[] }), telling, TOLD);
	const which = (ranges: readonly Lines[], isAll: boolean) => isAll ? isMany ? "They" : "It" : capital(spread(ranges));
	const said = (md: string, tone: "soft" | "faint" = "faint"): Block => ({ t: "text", tone, md });
	return some<Block>(
		{ t: "title", md: `Why ${name} ${isMany ? "are" : "is"} here` },
		first && (isFromFile ? said("It came with the file.", "soft") : { t: "list", items: [changed({ change: first.change, askedWith: first.askedWith, path } as Parameters<typeof changed>[0], telling)] }),
		first && !since.length && !before.length && !older.length && !unsure.length && said("No line of it has changed since."),
		first && others.length > 0 && said("Some of its lines are older than that:"),
		others.length > 0 && list(others),
		came && said(`${which(came.lines, !isDeclared && !others.length)} came with the file.`, "soft"),
		(first === null || older.length > 0) && [said(`${which(older, first === null || (!isDeclared && !since.length))} came before the changes that were read.`), more("Look further back", "back")],
		!isDeclared && !since.length && !older.length && said(unsure.length ? "Keating could not tell which change wrote it." : "There is nothing in it that one change could be told by."),
		isFromFile && whyFile(telling),
		isDeclared && since.length > 0 && [{ t: "title", md: `Why ${name} changed since` }, ...list(since)],
		!isFromFile && whyFile(telling),
	);
}

function sinceThen(telling: Teller, isAside: boolean): Block[] {
	const { since, times, unread, unasked } = telling.history.file(telling.path) ?? { since: [], times: 0, unread: 0, unasked: 0 };
	if (!since.length) return [];
	return [{ t: "fold", open: !isAside, title: `Why ${isAside ? "the file" : "it"} changed since (${unread ? `latest ${times}` : times})`, blocks: some<Block>(
		changes(since.map((change) => ({ change })), telling), unasked > 0 && more("Look for what was asked for behind older changes", "requests"), unread > 0 && more("Read the changes before those", "older"),
	) }];
}

/* Why it is there, told by git in the folder */

const answers = new Map<string, WhyAnswer>();
const placeOf = (study: Study, path: string, lines?: Lines) => `${study.codebase.key}@${study.codebase.repo.sha} ${path}${lines ? `:${lines.startLine}-${lines.endLine}` : ""}`;

function answered(answer: WhyAnswer, file: IndexedFile, lines: Lines | undefined, now: number): Block[] {
	const { name, isMany } = answer.declares ? { name: code(answer.declares.name), isMany: false } : lines ? called(file, lines) : { name: "this file", isMany: false };
	const told = (one: WhyAnswer["changes"][number]): Block[] => some<Block>(
		{ t: "title", level: 5, md: web(one.url) ? link(spans(one.title), web(one.url)!) : spans(one.title) },
		{ t: "text", tone: "faint", md: `${plain(one.author)}, ${ago(one.date, now)}, commit ${one.commit.slice(0, 7)}${one.lines?.length ? `, ${spread(one.lines)}` : ""}${one.isFirst ? ". The file came with it" : ""}` },
		one.said.flatMap(({ label, quotes, url, source, kind }): Block[] => [{ t: "text", tone: "when", md: plain(label) }, ...quotes.map((words): Block => ({ t: "quote", md: written(words), ...(kind === "commit" ? {} : { title: source }), ...(web(url) ? { go: web(url)! } : {}) }))]),
		one.turnedDown.length > 0 && [{ t: "text", tone: "when", md: "What was turned down" }, ...one.turnedDown.map((words): Block => ({ t: "quote", md: written(words) }))],
		one.guess && { t: "text", md: `${spans(one.guess)} ${GUESS}` },
		one.links.length > 0 && { t: "links", rows: one.links.flatMap(({ label, url }) => web(url) ? [{ md: plain(label), go: web(url)! }] : []) },
	);
	const [reasons, silent] = [answer.changes.filter((one) => one.hasReason || answer.changes.length <= TOLD), answer.changes.filter((one) => !one.hasReason && answer.changes.length > TOLD)];
	return some<Block>(
		{ t: "title", md: `Why ${name} ${isMany ? "are" : "is"} here` },
		answer.uncommitted.length > 0 && { t: "text", tone: "soft", md: `${capital(spread(answer.uncommitted))} ${answer.uncommitted.length > 1 || answer.uncommitted[0]!.endLine > answer.uncommitted[0]!.startLine ? "have" : "has"} not been committed yet.` },
		reasons.length > 0 ? { t: "list", items: reasons.slice(0, TOLD).map(told) } : silent.length > 0 && { t: "text", tone: "soft", md: `Keating found no reason in what was written about ${silent.length > 1 ? "these" : "this one"}.` },
		reasons.length > TOLD && { t: "fold", title: `${reasons.length - TOLD} more with a reason`, blocks: [{ t: "list", items: reasons.slice(TOLD).map(told) }] },
		silent.length > 0 && { t: "fold", title: plural(silent.length, reasons.length ? "other change" : "change"), blocks: [{ t: "links", rows: silent.map(({ title, date, url }) => ({ md: spans(title), note: ago(date, now), ...(web(url) ? { go: web(url)! } : {}) })) }] },
		answer.renamed && { t: "text", tone: "faint", md: `It got the name it has now ${ago(answer.renamed.date, now)}: ${spans(answer.renamed.title)}` },
	);
}

function whyInFolder(study: Study, file: IndexedFile, lines: Lines | undefined, now: number): Block[] {
	const [own, whole] = [lines && answers.get(placeOf(study, file.path, lines)), answers.get(placeOf(study, file.path))];
	const { name, isMany } = lines ? called(file, lines) : { name: "", isMany: false };
	return some<Block>(
		!whole && !own && [{ t: "title", md: "Why it is this way" }, { t: "text", tone: "soft", md: "What people wrote when they made this and changed it. Git keeps it with the code." }],
		lines && (own ? answered(own, file, lines, now) : ask(`Why ${isMany ? "are" : "is"} ${name.replaceAll("`", "")} here?`, "lines")),
		whole ? answered(whole, file, undefined, now) : ask("Why is this file here?", "file"),
	);
}

/** Looks up what a `why:` address asks for. What was found is in the next note. */
export async function lookUp(study: Study, what: string, path: string, lines: Lines | undefined, signal: AbortSignal): Promise<void> {
	const { history, texts, codebase: { folder } } = study;
	if (folder) {
		const own = what === "lines" ? lines : undefined;
		answers.set(placeOf(study, path, own), await runInFolder({ kind: "folder-why", directory: folder, place: `${path}${own ? `:${own.startLine}-${own.endLine}` : ""}` }, { signal }));
		return;
	}
	if (!history) return;
	const [work, id] = what.split(":") as [string, string?];
	if (work === "file") await history.readFile(path, { toFirst: true });
	else if (work === "first") await history.readFirst(path);
	else if (work === "requests") await history.readRequests(path);
	else if (work === "older") await history.readOlder(path);
	else if ((work === "lines" || work === "back") && lines) await history.readLines(path, lines, await texts.read(path, signal), { toFirst: work === "back", signal });
	else if (work === "discussion" && id) {
		const known = [...(history.file(path)?.since ?? []), history.file(path)?.first, ...(lines ? [...history.lines(path, lines)?.since ?? [], ...history.lines(path, lines)?.before ?? []].map(({ change }) => change) : []), lines && history.lines(path, lines)?.first?.change];
		const found = known.find((change) => change && change.commit.sha === id);
		if (found) await history.readDiscussion(found.commit);
	}
}

/** What the history says about a file or a part of the map: what is happening to it, what made it this way, and who knows it. */
export function storyOf(study: Study, id: string, views: ReadonlySet<string>, now: number): Block[] {
	const { story } = study.story.current();
	if (!story) return [];
	const { map: { atlas } } = study;
	const { edits, fixes, last, trend, threads, moments, people } = storyOfPart(atlas, story, id);
	const told = teller(study, story, views, now);
	const heat = atlas.nodes.get(id)?.kind === "file" ? undefined : heatOf(atlas, story);
	const lately = heat?.edits(id, heat.steps - 1);
	const mended = fixes > 0 ? fixes.toLocaleString() : "";
	return some<Block>(
		(edits > 0 || trend || threads.length > 0 || people.length > 0) && some<Block>(
			{ t: "title", md: heat ? "What is changing" : "How it changed" }, trend && { t: "text", md: told.prose(trend.text) },
			edits > 0 && { t: "text", tone: "faint", md: plain(heat ? `${lately ? plural(lately, "edit") : "No edits"} in ${stretchName(heat, story, heat.steps - 1)}.${mended ? ` Of ${plural(edits, "edit")} in all, ${mended} mended something.` : ""}`
				: `${plural(edits, "commit")} changed it${mended ? `, ${mended} of them to mend something` : ""}. The last was in ${stepName(story.pulse, last)}.`) },
			threads.flatMap((thread): Block[] => some<Block>({ t: "title", level: 5, md: spans(thread.title) }, thread.reasons[0] && { t: "text", tone: "soft", md: told.why(thread.reasons[0]) })),
			people.length > 0 && { t: "text", tone: "soft", md: `Known by ${told.names(people.map(({ id }) => id))}.` },
		),
		moments.length > 0 && [{ t: "title", md: "What made it this way", count: String(moments.length) }, ...folded(moments.map((moment) => ({ md: spans(moment.title), note: ago(moment.date, now), go: placeAt(moment.id) })), TOLD)],
	);
}

export async function note(study: Study, path: string, line: number | undefined, looking: Lines | undefined, views: ReadonlySet<string>, now = Date.now()) {
	const { navigator, codebase: { repo, folder, documents: { tour } }, history } = study;
	const { index } = navigator;
	const file = navigator.file(path);
	if (!file) throw new Error("This file was not read.");
	await history?.recalled;
	const position = index.files.indexOf(file);
	const module = index.modules[file.module];
	const tested = index.files.filter((other) => other.covers?.includes(position)).map((other) => ({ path: other.path, line: 1, names: [] }));
	const tests = new Set(tested.map((use) => use.path));
	const covers = (file.covers ?? []).map((target) => ({ path: index.files[target]!.path, line: 1, names: [] }));
	const stops = tour.stops.filter((stop) => stop.path === path);
	const nodes = outline(file);
	const telling = history && { history, repo, path, now, review: views.has("changes") && isForge(repo.kind) };
	const isAside = looking !== undefined && history?.lines(path, looking) !== undefined;
	return {
		eyebrow: [file.language && languageName(file.language), `${file.lines.toLocaleString()} lines`].filter(Boolean).join(" · "), title: path.split("/").pop(),
		blocks: some<Block>(
			file.summary && { t: "text", tone: "lede", md: spans(file.summary) },
			index.entryPoints.filter((point) => point.file === position).map(({ reason }): Block => ({ t: "text", glyph: "play", md: spans(reason) })),
			module && { t: "text", glyph: "folder", md: `Part of ${link(module.path === "." ? "the top folder" : code(module.path), partAt(module.path))}${module.purpose ? `: ${spans(module.purpose)}` : ""}` },
			{ t: "actions", actions: some(
				views.has("practice") && { label: "Quiz me on it", glyph: "quiz", go: `practise:${codeAt({ path }).slice(5)}` },
				{ label: "Ask about it", glyph: "message", kind: "ghost", go: codeAt({ path, startLine: 1, endLine: file.lines }, "lines") },
			) },
			telling && some<Block>(
				!history!.file(path) && [{ t: "title", md: "Why it is this way" }, { t: "text", tone: "soft", md: plain(`What people wrote when they made this and changed it. ${history!.hourly ? `Looking it up takes a few of the ${history!.hourly} questions ${history!.forge} answers in an hour.` : `Keating looks it up on ${history!.forge} when you ask.`}`) }],
				looking ? whyLines(file, looking, telling) : whyFile(telling), sinceThen(telling, isAside),
			),
			folder && whyInFolder(study, file, looking, now),
			storyOf(study, path, views, now),
			views.has("course") && stops.length > 0 && [{ t: "title", md: "In the course" }, { t: "links", rows: stops.map(({ id, title }) => ({ md: spans(title), go: `stop:${id}` })) }],
			nodes.length > 0 && some<Block>({ t: "title", md: "In this file" }, { t: "outline", rows: declared(path, nodes, line) }, file.symbolsOmitted && { t: "text", tone: "faint", md: `${file.symbolsOmitted} smaller names are not listed.` }),
			connected("Used by", navigator.usedBy(path).filter((use) => !tests.has(use.path))), connected("Uses", navigator.uses(path)), connected("Tested by", tested), connected("Tests", covers),
			file.external?.length && [{ t: "title", md: "Packages" }, { t: "text", md: file.external.map(code).join("  ") }],
		),
	};
}
