/**
 * The pages about a codebase, as data: what stands on each and what can be
 * chosen there. Every page is made from facts alone, so it can be tested
 * without a terminal. `host/flows/codebase.ts` decides which comes next.
 */
import { atlasPlate, plateCaption, type Atlas, type AtlasNode } from "../../../shared/codebase/atlas.js";
import { passMark, studyTime, type AccountActivity, type CodeActivity, type CodebaseCourse, type CourseLesson, type CourseUnit } from "../../../shared/codebase/course.js";
import { courseStanding, isBegun, type CourseRecord, type CourseStanding, type NextStep, type UnitStanding } from "../../../shared/codebase/course-progress.js";
import { capital, inWords, outcomeWords, stepKind, stepSubject, unitWords, whenOpens, withoutCodeSpans } from "../../../shared/codebase/course-words.js";
import type { CodebaseStory, StoryBasis, StoryMoment, StoryPerson, StoryQuote } from "../../../shared/codebase/story-types.js";
import { aboutOf } from "../../../shared/codebase/readme.js";
import { languageName, notTakenApart } from "../../../shared/codebase/tour.js";
import type { ChangeStep, ChangeWalkthrough, Citation, CodebaseIndex, IndexProgress, QuestionQuote, SearchResult } from "../../../shared/codebase/types.js";
import { ROLES } from "../../core/codebase-course.js";
import { dayOf, shortId } from "../../core/codebase-markdown.js";
import type { ChangeReason, ToldWords } from "../../core/codebase-why.js";
import type { StudiedChange } from "../../core/codebase-study.js";
import type { ChromeSpan } from "../chrome.js";
import type { SacredMenuRow } from "../sacred-menu.js";
import { relativeAge } from "../session-browser.js";
import type { LineMark, PageBlock } from "./blocks.js";
import { compact, drawParts, listParts, partName, TIE_MARKS, tiesTo } from "./parts.js";

export interface StudyRow extends SacredMenuRow {
  /** What choosing it means to whoever put it there. */
  readonly id: string;
}

/** Lines a question takes along. */
export interface ShownLines {
  readonly path: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly text: string;
}

export interface StudyPage {
  /** A page shown again under the same name keeps its place. */
  readonly id: string;
  /** Read in the header, after the name of the repository. */
  readonly title: string;
  readonly blocks: readonly PageBlock[];
  readonly rows: readonly StudyRow[];
  readonly selected?: string;
  /** Left and right lead somewhere. */
  readonly sides?: { readonly back: boolean; readonly ahead: boolean; /** What left does, when it is not a step back. */ readonly undoes?: string };
  readonly lines?: readonly ShownLines[];
  /** What the learner is being asked, and has not answered. */
  readonly question?: string;
  /** Marking another row changes what the page says. */
  readonly follows?: boolean;
  /** Something on it explains the code, which is help with whatever question is waiting. */
  readonly explains?: boolean;
  /** What leaving with Esc is called here, when it is not simply going back. */
  readonly leave?: string;
}

export const plural = (count: number, one: string, many = `${one}s`) => `${count.toLocaleString("en-GB")} ${count === 1 ? one : many}`;
export const listed = (all: readonly string[]) => (all.length < 2 ? all.join("") : `${all.slice(0, -1).join(", ")} and ${all.at(-1)}`);
const words = (text: string, more: Omit<PageBlock & { kind: "words" }, "kind" | "text"> = {}): PageBlock => ({ kind: "words", text, ...more });
const quiet = (text: string): PageBlock => words(text, { ink: "muted" });
export const GAP: PageBlock = { kind: "gap" };
/** With a full stop at its end, unless it has one. */
export const sentence = (text: string) => (/[.!?…]$/.test(text) ? text : `${text}.`);
const heading = (text: string, note?: string): PageBlock => ({ kind: "heading", text, ...(note ? { note } : {}) });
/** Parts of a page with a blank row between them; what is empty is left out. */
export const apart = (...parts: ReadonlyArray<readonly PageBlock[]>): PageBlock[] => parts.filter((part) => part.length > 0).flatMap((part, at) => (at ? [GAP, ...part] : part));

// --- places in the code -------------------------------------------------------------

export function linesAt(files: ReadonlyMap<string, string>, { path, startLine, endLine }: Pick<Citation, "path" | "startLine" | "endLine">): ShownLines | null {
  const text = files.get(path);
  if (text === undefined) return null;
  return { path, startLine, endLine, text: text.split("\n").slice(startLine - 1, endLine).join("\n") };
}

export function codeBlock(index: Pick<CodebaseIndex, "files">, lines: ShownLines, marks?: ReadonlyMap<number, LineMark>): PageBlock {
  const language = index.files.find((file) => file.path === lines.path)?.language ?? null;
  return { kind: "code", path: lines.path, startLine: lines.startLine, text: lines.text, language, ...(marks ? { marks } : {}) };
}

export const placeWords = ({ path, startLine, endLine }: Pick<Citation, "path" | "startLine" | "endLine">) => `${path}:${startLine}${endLine > startLine ? `-${endLine}` : ""}`;

// --- choosing one ------------------------------------------------------------------------

export interface KnownCodebase {
  readonly name: string;
  readonly title: string;
  readonly openedAt: Date;
  readonly due: number;
  readonly folder: string | null;
}

export interface PickFacts {
  readonly now: Date;
  /** The project the learner is in, when there is code in it. */
  readonly here: { readonly name: string; readonly title: string; readonly place: string } | null;
  readonly known: readonly KnownCodebase[];
  readonly picks: ReadonlyArray<{ readonly name: string; readonly title: string; readonly reason: string }>;
}

export const OPEN_ANOTHER = "another";

export function pickPage({ now, here, known, picks }: PickFacts): StudyPage {
  const others = known.filter(({ name }) => name !== here?.name);
  const visited = here && known.find(({ name }) => name === here.name);
  const due = (count: number) => (count > 0 ? `${count} due` : "");
  const read = new Set(known.map(({ name }) => name));
  return {
    id: "pick", title: "Learn a codebase",
    blocks: [
      words("Choose a repository, and Keating shows how it is built, who makes it and why, and teaches you to work in it."),
      quiet("Its code is read, never run. A folder on this computer stays here, except for the lines that go to your model when you ask the tutor about them."),
    ],
    rows: [
      ...(here ? [{ id: `open:${here.name}`, group: "Here", label: here.title, detail: here.place, hint: visited ? due(visited.due) || relativeAge(visited.openedAt, now) : "" }] : []),
      ...others.map((one): StudyRow => ({ id: `open:${one.name}`, group: "Before", label: one.title, ...(one.folder ? { detail: one.folder } : {}), hint: due(one.due) || relativeAge(one.openedAt, now) })),
      { id: OPEN_ANOTHER, group: "Another", label: "A folder or an address…", detail: "GitHub, Tangled, Radicle or a path" },
      ...picks.filter(({ name }) => !read.has(name)).slice(0, 4).map((pick): StudyRow => ({ id: `open:${pick.name}`, group: "To begin", label: pick.title, detail: pick.reason })),
    ],
  };
}

// --- reading one -----------------------------------------------------------------------------

const PHASES: ReadonlyArray<readonly [IndexProgress["phase"], string]> = [
  ["resolving", "Finding the commit"], ["listing", "Reading the list of files"], ["fetching", "Reading files"], ["analysing", "Taking the code apart"], ["linking", "Connecting the files"],
];

export function readingPage(title: string, progress: IndexProgress | null): StudyPage {
  const now = PHASES.findIndex(([phase]) => phase === (progress?.phase ?? "resolving"));
  return {
    id: "reading", title, rows: [], leave: "stops",
    blocks: [
      heading(`Reading ${title}`), GAP,
      {
        kind: "drawing",
        draw: (width, glyphMode) => PHASES.map(([, label], at): ChromeSpan[] => {
          const [done, todo, full, empty] = glyphMode === "ascii" ? ["+", ".", "=", "-"] : ["✓", "·", "━", "─"];
          const mark: ChromeSpan = at < now ? { text: `${done} `, ink: "success" } : at === now ? { text: glyphMode === "ascii" ? "> " : "› ", ink: "accent", bold: true } : { text: `${todo} `, ink: "rule" };
          const name: ChromeSpan = { text: label.padEnd(26), ink: at === now ? "text" : "muted" };
          if (at !== now || !progress?.filesTotal) return [mark, name];
          const room = Math.max(8, Math.min(32, width - 26 - 2 - 16));
          const filled = Math.round((progress.filesDone / progress.filesTotal) * room);
          return [mark, name, { text: full.repeat(filled), ink: "accent" }, { text: empty.repeat(room - filled), ink: "rule" }, { text: `  ${progress.filesDone} of ${progress.filesTotal}`, ink: "muted" }];
        }),
      },
      GAP, quiet("Keating reads the code and does not run it."),
    ],
  };
}

export function troublePage(title: string, message: string): StudyPage {
  return {
    id: "trouble", title,
    blocks: [heading("It could not be opened"), GAP, ...message.split("\n").filter((line) => line.trim()).map((line) => words(line))],
    rows: [{ id: "retry", label: "Try again" }, { id: OPEN_ANOTHER, label: "Choose another one" }],
  };
}

// --- the overview ----------------------------------------------------------------------------------

export interface OverviewFacts {
  readonly now: Date;
  readonly index: CodebaseIndex;
  readonly atlas: Atlas;
  /** Null while it is being made. */
  readonly course: CodebaseCourse | null;
  readonly record: CourseRecord | undefined;
  /** Undefined while its history is being read, null when there is none. */
  readonly story: CodebaseStory | null | undefined;
  readonly trouble: string | null;
  readonly due: { readonly questions: number; readonly fresh: number };
  readonly cardsDue: number;
  readonly isOnForge: boolean;
  /** Steps of what changed since the learner was last here. */
  readonly news: number;
  /** Rows to spare on the screen, which decides how closely the parts are set. */
  readonly rows: number;
}

export function languagesOf({ stats }: Pick<CodebaseIndex, "stats">): string {
  const shares = stats.languages.slice(0, 3).map(({ language, lines }) => ({ name: languageName(language), share: Math.round((lines / Math.max(1, stats.lines)) * 100) })).filter(({ share }) => share > 0);
  return shares.length === 1 ? shares[0]!.name : shares.map(({ name, share }) => `${name} ${share}%`).join(", ");
}

function factsLine({ repo, stats, license }: CodebaseIndex): string {
  const state = repo.dirty ? "with changes not committed yet" : repo.committedAt ? `commit ${shortId(repo.sha)}, ${new Date(repo.committedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })}` : repo.kind === "local" ? "as it is now" : `commit ${shortId(repo.sha)}`;
  return [plural(stats.analysedFiles, "file"), `${compact(stats.lines)} lines`, languagesOf({ stats }), license?.spdx ?? "", state].filter(Boolean).join(" · ");
}

export interface NextWords { readonly label: string; readonly detail: string; readonly hint: string }

/** What would be best to do now in a course. */
export function nextWords(course: CodebaseCourse, record: CourseRecord | undefined, next: NextStep, units: readonly UnitStanding[], now: number): NextWords {
  switch (next.kind) {
    case "finished": return { label: "The course", detail: "you have shown all of it", hint: "" };
    case "wait": return { label: "The course", detail: `the next questions come ${whenOpens(next.from, now)}`, hint: "" };
    case "check": {
      const asked = units.find(({ unit }) => unit === next.unit)!.next.set.activities.length;
      return next.isOpen ? { label: `Go on with the checkpoint`, detail: withoutCodeSpans(next.unit.title), hint: "" }
        : next.purpose === "recall" ? { label: "What stayed?", detail: withoutCodeSpans(next.unit.title), hint: plural(asked, "question") }
        : { label: "Take the checkpoint", detail: withoutCodeSpans(next.unit.title), hint: plural(asked, "question") };
    }
    case "lesson": {
      const isFirst = !record || !isBegun(record);
      const isOpened = next.lesson.activities.some(({ id }) => record?.activities[id]);
      return { label: isFirst ? "Start the course" : isOpened ? "Go on where you were" : "The next lesson", detail: withoutCodeSpans(next.lesson.title), hint: isFirst ? studyTime(...course.units) : `${next.lesson.minutes} min` };
    }
  }
}

const folderName = (path: string) => (path === "." ? "the top folder" : `\`${path}\``);
const personWords = ({ name, roles }: StoryPerson) => `${name}${roles.length ? ` ${ROLES[roles[0]!]}` : ""}`;

/** Who said something, in what, and when; with the address where there is one. */
export function sourceWords(story: CodebaseStory, { source }: Pick<StoryQuote, "source">): string {
  const found = story.sources.find(({ id }) => id === source);
  if (!found) return "";
  const by = story.people.find(({ id }) => id === found.by)?.name;
  const at = found.citation ? placeWords(found.citation) : found.title;
  return [by ? `${by}, in ${at}` : at, found.date ? dayOf(found.date) : "", found.citation ? "" : found.url ?? ""].filter(Boolean).join(" · ");
}

const quoteFrom = (story: CodebaseStory, quote: StoryQuote): PageBlock => ({ kind: "quote", text: quote.text, from: sourceWords(story, quote) });

export function overviewPage(facts: OverviewFacts): StudyPage {
  const { index, atlas, course, record, story, trouble, due, cardsDue, now } = facts;
  const unread = notTakenApart(index);
  const plate = atlasPlate(atlas, "");
  const caption = plateCaption(plate);
  const standing = course ? courseStanding(course, record, now.getTime()) : null;
  const next = course && standing && course.units.length ? nextWords(course, record, standing.next, standing.units, now.getTime()) : null;
  // With nothing to do in the course for now, one row says so.
  const isDue = standing?.next.kind === "lesson" || standing?.next.kind === "check";
  const makers = story?.people.filter(({ kind }) => kind === "person") ?? [];
  // The oldest is who began it; the others are named in the order they came.
  const people = makers.slice(0, 3).map(personWords);
  const beside = [...(plate.rest ? [partName(plate.rest)] : []), ...plate.around.map(partName)];
  return {
    id: "overview", title: "",
    blocks: apart(
      [...(aboutOf(index) ? [words(aboutOf(index))] : []), quiet(factsLine(index)), ...(unread ? [quiet(`Keating cannot take ${unread} apart yet, so it can say little about that code.`)] : [])],
      [heading("What it is made of", plate.rows.length > 1 ? "each part uses those below it" : ""), { kind: "drawing", draw: facts.rows < 26 ? listParts(plate) : drawParts(plate, null, facts.rows < 30) }, ...(facts.rows < 26 ? [] : [GAP]), ...(caption ? [words(caption)] : []), ...(beside.length ? [quiet(`Beside them: ${listed(beside)}.`)] : [])],
      index.entryPoints.length ? [heading("Where it starts"), ...index.entryPoints.slice(0, 3).map(({ file, line, reason }) => words(`\`${index.files[file]!.path}${line ? `:${line}` : ""}\` · ${sentence(reason)}`))] : [],
      story ? [
        heading("Who makes it, and why"),
        ...(story.purpose[0] ? [quoteFrom(story, story.purpose[0])] : []),
        ...(people.length ? [words(`${listed(people)}${makers.length > 3 ? `, and ${plural(makers.length - 3, "other")}` : ""}.`)] : []),
        ...(story.direction.parts[0] ? [words(`Now, in ${folderName(story.direction.parts[0].module)}: ${story.direction.parts[0].text}`)] : []),
      ] : story === undefined ? [heading("Who makes it, and why"), quiet("Reading how it came to be…")] : trouble ? [heading("Who makes it, and why"), quiet(trouble)] : [],
    ),
    rows: [
      next && isDue ? { id: "next", group: "Learn", label: next.label, detail: next.detail, hint: next.hint }
        : next ? { id: "course", group: "Learn", label: next.label, detail: next.detail, hint: `${standing!.shown} shown` }
        : { id: "course", group: "Learn", label: "The course", detail: course ? "there is nothing here that it could ask about" : "being made from the code…" },
      ...(next && isDue ? [{ id: "course", group: "Learn", label: "The course", detail: plural(course!.units.length, "unit"), hint: `${standing!.shown} shown` }] : []),
      ...(due.questions || due.fresh ? [{ id: "practice", group: "Learn", label: "Practice", detail: due.fresh ? "questions the code settles" : "nothing new left to ask", hint: due.questions ? `${due.questions} due` : "" }] : []),
      ...(cardsDue ? [{ id: "cards", group: "Learn", label: "Names to remember", hint: `${cardsDue} due` }] : []),
      ...(facts.news ? [{ id: "news", group: "Look", label: "What is new", detail: "since you were here", hint: plural(facts.news, "step") }] : []),
      { id: "parts", group: "Look", label: "Its parts", detail: "what each is for and what it leans on" },
      ...(story ? [{ id: "story", group: "Look", label: "Its story", detail: `${plural(story.moments.length, "turning point")}, in the words of its makers` }] : []),
      { id: "find", group: "Look", label: "Find something in it", detail: "a name, or a few words" },
      { id: "change", group: "Look", label: "Review a change", detail: facts.isOnForge ? "a commit, a pull request, or a range" : "a commit, a range, or what is not committed" },
      ...(facts.isOnForge ? [{ id: "newer", group: "More", label: "Look for something newer", detail: "asks its forge" }] : []),
      { id: OPEN_ANOTHER, group: "More", label: "Another codebase" },
    ],
  };
}

// --- its parts ------------------------------------------------------------------------------------------

const keyFiles = (index: CodebaseIndex, node: AtlasNode) => [...node.files].map((at) => index.files[at]!).filter(({ category }) => category === "source").sort((a, b) => b.rank - a.rank).slice(0, 3);

/** One level of the parts, with one of them picked out. */
export function partsPage(atlas: Atlas, id: string, picked: string | null, rows: number): StudyPage {
  const { index } = atlas;
  const plate = atlasPlate(atlas, id);
  const boxes = [...plate.rows.flat(), ...(plate.rest ? [plate.rest] : []), ...plate.around];
  const one = boxes.find((node) => node.id === picked) ?? boxes[0] ?? null;
  const tie = tiesTo(plate, one?.id ?? null);
  const named = (state: "uses" | "usedBy") => boxes.filter((node) => [state, "both"].includes(tie(node.id) ?? "")).map(partName);
  const [uses, users] = [named("uses"), named("usedBy")];
  const proof = one && plate.links.filter(({ from }) => from === one.id).flatMap(({ proofs }) => proofs)[0];
  return {
    id: `parts:${id}`, title: id ? partName(plate.node) : "Its parts", explains: true, follows: true, ...(one ? { selected: one.id } : {}),
    blocks: apart(
      one ? [
        words(partName(one), { bold: true, ink: "accent" }),
        ...(one.purpose ? [words(one.purpose)] : []),
        quiet([one.kind === "file" ? "" : plural(one.files.length, "file"), `${compact(one.lines)} lines`].filter(Boolean).join(" · ")),
        ...(uses.length ? [words(`Uses ${listed(uses)}.`, { mark: "▼", markInk: "info" })] : []),
        ...(users.length ? [words(`Used by ${listed(users)}.`, { mark: "▲", markInk: "info" })] : []),
        ...(proof ? [quiet(`For example ${proof.from}:${proof.line}${proof.names.length ? ` takes ${listed(proof.names.slice(0, 3).map((name) => `\`${name}\``))} from ${proof.to}` : ` uses ${proof.to}`}.`)] : []),
        ...(one.kind === "file" ? [] : keyFiles(index, one).map((file) => quiet(`\`${file.path}\`${file.summary ? ` · ${file.summary}` : ""}`))),
      ] : [quiet("There is no code here to draw.")],
      [{ kind: "drawing", draw: drawParts(plate, one?.id ?? null, rows < 30) }],
    ),
    rows: boxes.map((node) => ({ id: node.id, lead: `${TIE_MARKS[tie(node.id) ?? "picked"]} `, label: partName(node), hint: node.kind === "file" ? "file" : plural(node.files.length, "file"), ...(node.role === "around" ? { group: "Beside" } : { group: "Code" }) })),
  };
}

export function filePage(index: CodebaseIndex, lines: ShownLines, focus?: { startLine: number; endLine: number }): StudyPage {
  const at = index.files.findIndex((file) => file.path === lines.path);
  const file = index.files[at];
  const users = index.files.filter((other) => other.imports.some(({ to }) => to === at)).map(({ path }) => path);
  const uses = (file?.imports ?? []).map(({ to }) => index.files[to]!.path);
  const marks = focus && new Map(Array.from({ length: focus.endLine - focus.startLine + 1 }, (_, step) => [focus.startLine + step, "here"] as const));
  const near = (id: string, group: string, paths: readonly string[]): StudyRow[] => {
    const all = [...new Set(paths)];
    return all.slice(0, 5).map((path) => ({ id: `${id}:${path}`, group: all.length > 5 ? `${group}, 5 of ${all.length}` : group, label: path }));
  };
  return {
    id: `file:${lines.path}`, title: lines.path, explains: true, lines: [focus ? { path: lines.path, ...focus, text: lines.text.split("\n").slice(focus.startLine - lines.startLine, focus.endLine - lines.startLine + 1).join("\n") } : lines],
    blocks: [...(file?.summary ? [words(file.summary), GAP] : []), codeBlock(index, lines, marks)],
    rows: [...near("file", "Uses", uses), ...near("file", "Used by", users)],
  };
}

// --- its story --------------------------------------------------------------------------------------------

const BASIS: Readonly<Record<StoryBasis, string>> = { stated: "", linked: "", inferred: "Keating's guess, since nobody wrote it down: " };
/** That no reason was found is not a guess at one. */
const reasonWords = (basis: StoryBasis, text: string) => (text.startsWith("Keating found no reason") ? text : `${BASIS[basis]}${text}`);
const monthOf = (date: string) => new Date(date).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });

const monthsOf = (from: string, to: string) => (monthOf(from) === monthOf(to) ? monthOf(from) : `${monthOf(from)} to ${monthOf(to)}`);

export function storyPage(story: CodebaseStory): StudyPage {
  const { purpose, eras, threads, direction, foundations, takingPart, coverage, people, moments } = story;
  const source = (id: string) => story.sources.find((one) => one.id === id);
  const persons = people.filter(({ kind }) => kind === "person");
  const programs = people.filter(({ kind }) => kind !== "person").map(({ name }) => name);
  const areas = (paths: readonly string[]) => paths.length ? ` Knows ${listed(paths.slice(0, 3).map(folderName))}.` : "";
  const reach = [plural(coverage.commits, "commit"), coverage.pulls ? plural(coverage.pulls, "proposed change") : "", coverage.issues ? plural(coverage.issues, "issue") : ""].filter(Boolean);
  const item = (text: string) => words(text, { mark: "·", markInk: "border" });
  const issue = (id: string) => { const one = source(id); return one ? [item(`${one.title}${one.url ? `  ${one.url}` : ""}`)] : []; };
  return {
    id: "story", title: "Its story", explains: true,
    blocks: apart(
      [quiet(`Read from ${listed(reach)}${coverage.from && coverage.to ? `, ${monthsOf(coverage.from, coverage.to)}` : ""}${coverage.complete ? ", back to the first" : ""}. No model wrote any of this.`)],
      purpose.length ? [heading("Why it exists"), ...purpose.map((quote) => quoteFrom(story, quote))] : [],
      eras.length ? [heading("How it got here"), ...eras.flatMap(({ from, to, title, summary }) => [words(`${monthsOf(from, to)}: ${title}`, { bold: true }), words(summary, { ink: "muted" })])] : [],
      persons.length ? [heading("Who makes it", "in the order they came"), ...persons.slice(0, 12).map((one) => item(`${one.name}${one.roles.length ? ` ${listed(one.roles.map((role) => ROLES[role]))}` : ""}.${areas(one.areas)}`)),
        ...(persons.length > 12 ? [quiet(`And ${plural(persons.length - 12, "other")}.`)] : []), ...(programs.length ? [quiet(`Programs that wrote or updated parts of it: ${listed(programs)}.`)] : [])] : [],
      threads.length || direction.parts.length ? [heading("What is happening now"), ...direction.parts.slice(0, 5).map(({ module, text }) => item(`${folderName(module)}: ${text}`)), ...threads.filter(({ open }) => open).slice(0, 4).map(({ title }) => item(title))] : [],
      direction.planned.length || direction.wanted.length ? [heading("What comes next"), ...direction.planned.slice(0, 3).map((quote) => quoteFrom(story, quote)), ...direction.wanted.slice(0, 3).flatMap(issue)] : [],
      foundations.length ? [heading("What it rests on"), ...foundations.slice(0, 6).map(({ id, title, url }) => item(`${title ?? id}  ${url}`))] : [],
      takingPart.guide || takingPart.decisions || takingPart.firstIssues.length ? [heading("Joining in"), ...(takingPart.guide ? [item(`Read \`${takingPart.guide}\` before you change anything.`)] : []), ...(takingPart.decisions ? [quoteFrom(story, takingPart.decisions)] : []), ...takingPart.firstIssues.slice(0, 3).flatMap(issue)] : [],
      coverage.gaps.length ? [heading("What is missing"), ...coverage.gaps.map(item)] : [],
    ),
    // The latest are nearest to the code as it is.
    rows: [...moments].reverse().map((moment) => ({ id: moment.id, group: "Turning points", label: moment.title, hint: monthOf(moment.date) })),
  };
}

export function momentPage(story: CodebaseStory, moment: StoryMoment): StudyPage {
  const played = (part: StoryMoment["people"][number]["part"]) => moment.people.filter((one) => one.part === part).map(({ person }) => story.people.find(({ id }) => id === person)?.name ?? "").filter(Boolean);
  const [made, raised, reviewed] = [played("made"), played("raised"), played("reviewed")];
  const who = [raised.length ? `Raised by ${listed(raised)}.` : "", made.length ? `Made by ${listed(made)}.` : "", reviewed.length ? `Reviewed by ${listed(reviewed)}.` : ""].filter(Boolean).join(" ");
  return {
    id: `moment:${moment.id}`, title: "A turning point", explains: true,
    blocks: apart(
      [words(moment.title, { bold: true }), quiet([dayOf(moment.date), who].filter(Boolean).join(" · "))],
      moment.problem ? [heading("What led to it"), quoteFrom(story, moment.problem)] : [],
      moment.reasons.length ? [heading("Why it was done"), ...moment.reasons.flatMap((reason) => [words(reasonWords(reason.basis, reason.text)), ...reason.quotes.map((quote) => quoteFrom(story, quote))])] : [],
      moment.turnedDown.length ? [heading("What was turned down"), ...moment.turnedDown.map((quote) => quoteFrom(story, quote))] : [],
      moment.paths.length ? [heading("What it changed"), ...moment.paths.slice(0, 6).map((path) => words(`\`${path}\``, { mark: "·", markInk: "border" })), ...(moment.paths.length > 6 ? [quiet(`And ${plural(moment.paths.length - 6, "other file")}.`)] : [])] : [],
    ),
    rows: [...(moment.change ? [{ id: "change", label: "Walk through this change", detail: "step by step, with the code before and after" }] : [])],
  };
}

// --- the course ---------------------------------------------------------------------------------------------

const MARKS = { done: "✓", open: "○", part: "◐" } as const;

/** Marks for every step of a lesson or question of a checkpoint, and where the learner is in them. */
export function trail(results: ReadonlyArray<"right" | "wrong" | "done" | null>, at: number | null): PageBlock {
  return {
    kind: "drawing",
    draw: (_, glyphMode) => [results.flatMap((result, position): ChromeSpan[] => {
      const isAscii = glyphMode === "ascii";
      const glyph = position === at ? (isAscii ? "o" : "◆") : result === "right" ? (isAscii ? "+" : "●") : result === "wrong" ? (isAscii ? "x" : "✗") : result === "done" ? (isAscii ? "+" : "●") : isAscii ? "." : "○";
      return [{ text: `${glyph} `, ink: result === "wrong" ? "warning" : position === at ? "accent" : result ? "success" : "border", bold: position === at }];
    })],
  };
}

const unitMark = ({ shownAt, recalledAt, lessons, open }: UnitStanding) => (recalledAt !== undefined || shownAt !== undefined ? MARKS.done : open || lessons.some(({ done }) => done > 0) ? MARKS.part : MARKS.open);

export function coursePage(course: CodebaseCourse, record: CourseRecord | undefined, standing: CourseStanding, now: number): StudyPage {
  const { units, shown, recalled } = standing;
  const next = nextWords(course, record, standing.next, units, now);
  return {
    id: "course", title: "Course",
    blocks: apart(
      [words(course.promise)],
      [quiet(`${shown} of ${plural(units.length, "unit")} shown${recalled ? `, ${recalled} still known later` : ""} · ${studyTime(...course.units)} of lessons`),
        quiet("Lessons are practice. A unit counts as shown when you pass its checkpoint without help, and hours later Keating asks again.")],
      standing.isFinished ? [words("You have shown the whole course. Practice brings questions back when they are due.", { ink: "success" })]
        : standing.next.kind === "wait" ? [words(`There is nothing to do here for now: ${next.detail}.`)] : [],
    ),
    rows: [
      ...(standing.next.kind === "lesson" || standing.next.kind === "check" ? [{ id: "next", group: "Now", label: next.label, detail: next.detail, hint: next.hint }] : []),
      ...units.map((one, at): StudyRow => ({ id: one.unit.id, group: "Units", lead: `${unitMark(one)} `, label: `${at + 1}. ${withoutCodeSpans(one.unit.title)}`, hint: shortStanding(one, now) })),
    ],
  };
}

/** Where a unit stands, in as few words as a column has room for. */
function shortStanding(standing: UnitStanding, now: number): string {
  const { open, shownAt, recalledAt, lessons, next, misses } = standing;
  if (open) return "checkpoint begun";
  if (recalledAt !== undefined) return "still known";
  if (shownAt !== undefined) return standing.unit.kind !== "change" && next.from <= now ? "ask me again" : "shown";
  const done = lessons.filter(({ isDone }) => isDone).length;
  if (misses) return "not shown yet";
  return done ? `${done} of ${lessons.length} lessons` : studyTime(standing.unit);
}

export function unitPage(standing: UnitStanding, now: number): StudyPage {
  const { unit, lessons, next, open, latest } = standing;
  const asked = next.set.activities.length;
  const isOpen = open !== undefined || next.from <= now;
  const check = open ? "go on where you stopped" : !isOpen ? `opens ${whenOpens(next.from, now)}` : next.purpose === "recall" ? "from memory" : `${inWords(passMark(asked))} right of ${inWords(asked)} show the unit`;
  return {
    id: `unit:${unit.id}`, title: withoutCodeSpans(unit.title),
    blocks: apart([words(`You will be able to ${unit.outcome}.`)], [quiet(`${unitWords(standing, now)}.`)]),
    rows: [
      ...lessons.map(({ lesson, done, isDone }): StudyRow => ({ id: lesson.id, group: "Lessons", lead: `${isDone ? MARKS.done : done ? MARKS.part : MARKS.open} `, label: withoutCodeSpans(lesson.title), hint: done && !isDone ? `${done} of ${lesson.activities.length}` : `${lesson.minutes} min` })),
      { id: "check", group: "Then", label: next.purpose === "recall" ? "What stayed?" : "Checkpoint", detail: check, ...(isOpen ? {} : { ink: "muted" as const }) },
      ...(latest ? [{ id: "latest", group: "Then", label: "How the last one went" }] : []),
    ],
    selected: lessons.find(({ isDone }) => !isDone)?.lesson.id ?? "check",
  };
}

export const quoteWords = ({ title, url, date }: Pick<QuestionQuote, "title" | "url" | "date">) => [title, date ? dayOf(date) : "", url ?? ""].filter(Boolean).join(" · ");

/** What is said before the first step: why the lesson is there, and what the record says about its code. */
export function lessonIntro({ aim, brief, reason }: CourseLesson): PageBlock[] {
  return [
    words(aim, { ink: "muted" }), ...(brief ? [words(brief)] : []),
    ...(reason ? [words(`From its history: ${reason.text}`), ...reason.quotes.slice(0, 2).map((quote): PageBlock => ({ kind: "quote", text: quote.text, from: quoteWords(quote) }))] : []),
  ];
}

export function stepHead(lesson: CourseLesson, activity: CodeActivity, record: CourseRecord): PageBlock[] {
  const at = lesson.activities.indexOf(activity);
  return [
    trail(lesson.activities.map(({ id }) => { const done = record.activities[id]; return !done ? null : done.credit === undefined ? "done" : done.credit >= 1 ? "right" : "wrong"; }), at),
    quiet(`Step ${at + 1} of ${lesson.activities.length} · ${stepKind(activity)}`),
  ];
}

export function accountBlocks({ title, text, basis, quotes, people }: AccountActivity): PageBlock[] {
  return apart(
    [words(title, { bold: true }), words(reasonWords(basis, text))],
    quotes.map((quote): PageBlock => ({ kind: "quote", text: quote.text, from: quoteWords(quote) })),
    people?.length ? people.map((one) => words(`${one.name}${one.roles.length ? ` ${listed(one.roles.map((role) => ROLES[role]))}` : ""}.`, { mark: "·", markInk: "border" })) : [],
  );
}

/** A lesson summed up: what each step came to, and what to do next. */
export function lessonEndPage(lesson: CourseLesson, record: CourseRecord, onward: { label: string; detail: string }): StudyPage {
  const missed = lesson.activities.filter(({ id }) => (record.activities[id]?.credit ?? 1) < 1).length;
  return {
    id: `end:${lesson.id}`, title: withoutCodeSpans(lesson.title),
    blocks: apart(
      [heading("The end of this lesson")],
      [words(missed ? `${missed === 1 ? "One step" : `${capital(inWords(missed))} steps`} did not come out right. Doing ${missed === 1 ? "it" : "them"} again is worth more than reading on.` : "A lesson is practice, so none of this is held against you or for you. The checkpoint decides.")],
    ),
    rows: [
      { id: "onward", group: "Next", label: onward.label, detail: onward.detail },
      ...lesson.activities.map((activity, at): StudyRow => {
        const done = record.activities[activity.id];
        const subject = stepSubject(activity);
        return { id: activity.id, group: "Steps", label: `${at + 1}. ${stepKind(activity)}`, ...(subject ? { detail: withoutCodeSpans(subject) } : {}), hint: outcomeWords(done).toLowerCase(), ...(done?.credit !== undefined && done.credit < 1 ? { hintInk: "warning" as const } : {}) };
      }),
    ],
  };
}

// --- looking for something -------------------------------------------------------------------------------------

export function foundPage(query: string, results: readonly SearchResult[]): StudyPage {
  return {
    id: `found:${query}`, title: `Find “${query}”`, explains: true,
    blocks: results.length ? [quiet(`${plural(results.length, "place")}, best first.`)] : [words(`Nothing here matches “${query}”.`), quiet("Try a name from the code, or fewer words.")],
    rows: [...results.map((result, at): StudyRow => ({ id: String(at), label: result.symbol ?? result.path.split("/").at(-1)!, detail: `${result.path}:${result.startLine}  ${result.preview.trim()}` })), { id: "again", label: "Look for something else", ink: "accent" }],
  };
}

// --- a change ------------------------------------------------------------------------------------------------------

const wordsSaid = ({ label, quotes, by, date, url, source }: ToldWords): PageBlock[] => quotes.map((text) => ({ kind: "quote", text, from: [by ? `${label.replace(/\s+says?$/, "")}, ${by}` : label.replace(/\s+says?$/, ""), source, date ? dayOf(date) : "", url ?? ""].filter(Boolean).join(" · ") }));

function reasonBlocks(why: ChangeReason): PageBlock[] {
  return [
    heading("Why it was made"), ...why.said.flatMap(wordsSaid), ...why.turnedDown.map((text) => words(`Turned down: ${text}`)),
    ...(why.guess && !why.hasReason ? [words(`Keating's guess: ${why.guess}`)] : []), ...(why.silence ? [quiet(why.silence)] : []),
  ];
}

const KINDS: Readonly<Record<ChangeStep["kind"], string>> = { "entry-point": "way in", signature: "signature", added: "new", removed: "gone", moved: "moved", modified: "changed", dependency: "package" };

export function changePage({ title, why, walkthrough, questions }: StudiedChange): StudyPage {
  const { steps, summary, affected } = walkthrough;
  return {
    id: "change", title: "A change", explains: true,
    blocks: apart(
      [words(title, { bold: true })],
      steps.length ? [words(summary), ...(affected.modules.length ? [quiet(`Parts it touches: ${listed(affected.modules.map((path) => (path === "." ? "the top folder" : path)))}.`)] : [])] : [words("Nothing that Keating reads is different.")],
      why ? reasonBlocks(why) : [],
    ),
    rows: [
      ...steps.map((step, at): StudyRow => ({ id: String(at), group: "Step by step", label: `${at + 1}. ${withoutCodeSpans(step.title)}`, hint: KINDS[step.kind] })),
      ...(questions.questions.length ? [{ id: "questions", group: "Then", label: "Check yourself", detail: "questions about what it did", hint: String(questions.questions.length) }] : []),
      { id: "other", group: "Then", label: "Another change" },
    ],
  };
}

export function changeStepPage({ steps }: ChangeWalkthrough, at: number, language: string | null): StudyPage {
  const step = steps[at]!;
  const { before, after, excerpts } = step;
  const side = (cited: Citation | null, text: string | undefined) => (cited && text !== undefined ? { text, startLine: cited.startLine } : undefined);
  const [old, now] = [side(before, excerpts.before), side(after, excerpts.after)];
  const seen = after ?? before;
  const text = excerpts.after ?? excerpts.before;
  return {
    id: `change:${step.id}`, title: `Step ${at + 1} of ${steps.length}`, explains: true, sides: { back: at > 0, ahead: true },
    ...(seen && text !== undefined ? { lines: [{ path: seen.path, startLine: seen.startLine, endLine: seen.endLine, text }] } : {}),
    blocks: apart(
      [trail(steps.map((_, position) => (position < at ? "done" : null)), at), words(step.title, { bold: true })],
      [...(step.what ? [words(step.what)] : []), ...(step.why ? [words(step.why)] : [])],
      old || now ? [{ kind: "diff", path: seen!.path, language, ...(old ? { before: old } : {}), ...(now ? { after: now } : {}) }] : [quiet(`In ${step.path}. There are no lines to show for it.`)],
    ),
    rows: [{ id: "next", label: at + 1 < steps.length ? "Next step" : "Back to the change" }],
  };
}
