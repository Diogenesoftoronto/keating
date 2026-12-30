/**
 * `keating codebase story`: who makes a repository, why it is the way it is and
 * where it is going. The past of a folder on this computer is read here with
 * git, whole and without asking a server; the readers in `shared/codebase/story`
 * ask the forge for any other. The terminal shows enough to know a project by,
 * and the page has everything, each statement with the words it rests on.
 */
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import {
  asShown, changeName, checkpointIds, createGitLogParser, FORGES, GIT_LOG_ARGUMENTS, GIT_TAG_ARGUMENTS, isForge, parseGitTags, titleOfSubject,
  type CodebaseIndex, type CodebaseQuestion, type CodebaseStory, type HistoryCommit, type RepoRef, type RepositoryHistory, type StoryChange, type StoryMoment, type StoryPerson, type StoryQuote, type StoryReason, type StoryRole, type StorySource, type StoryThread,
} from "../../shared/codebase/index.js";
import { commitGap, listed } from "../../shared/codebase/story/history.js";
import { likeness } from "../../shared/codebase/story/topics.js";
import { monthOf } from "../../shared/codebase/story/words.js";
import type { Voice } from "./codebase.js";
import { ROLES } from "./codebase-course.js";
import { openRepository, type GitRepository } from "./codebase-git.js";
import { code, dayOf, exam, lineWords, linked, page, prose, shortId, type PageOptions } from "./codebase-markdown.js";
import { findCommit } from "./codebase-source.js";
import { addressesIn, readRequests } from "./codebase-why.js";

/* ── Reading the past of a folder ────────────────────────────────────────── */

/** Of a longer history the latest are read, and the first ones to see who began it. */
const MOST_COMMITS = 50_000;
const FIRST_COMMITS = 100;
/** Recorded sessions that are looked up, the latest first. */
const MOST_RECORDS = 200;

export interface FolderHistoryOptions {
  /** A branch, tag or commit to stop at instead of the one that is checked out. */
  ref?: string | null;
  now(): number;
  /** The latest commits to read, 50,000 unless told otherwise. */
  most?: number;
  /** Hears how many commits have been read so far. */
  onCommits?(count: number): void;
}

export interface FolderHistory {
  /** Of the whole repository around the folder. `buildStory` narrows it to what the index covers. */
  history: RepositoryHistory;
  /** Where the project is on a forge. */
  home: RepoRef | null;
  /** The folder in its repository; "" for the top. */
  subpath: string;
}

/** Everything git and Entire keep on this computer about how a folder came to be. */
export async function readFolderHistory(folder: string, { ref = null, now, most = MOST_COMMITS, onCommits }: FolderHistoryOptions): Promise<FolderHistory> {
  const repository = await openRepository(resolve(folder)).catch((error: Error) => { throw /not a git repository/i.test(error.message) ? new Error(`${folder} is not in a git repository, so nothing is on record of how it came to be.`) : error; });
  const tip = ref === null ? repository.head : (await findCommit(folder, ref)).commit;
  if (!tip) throw new Error(`Nothing has been committed in ${folder} yet, so there is no story to tell.`);
  const { root, prefix, home, run } = repository;
  const subpath = prefix.replace(/\/$/, "");
  const [{ gitHub, commitUrl }, isPartial, cutOff, tags] = await Promise.all([
    addressesIn(repository, tip), run(["config", "--get-regexp", "^remote\\..*\\.promisor$"]).then(Boolean, () => false), cutOffIn(repository),
    run(GIT_TAG_ARGUMENTS.map((one) => one === "--merged=HEAD" ? `--merged=${tip}` : one)),
  ]);
  // A partial clone would fetch every version of every file to say how much changed. It still knows which commits changed the folder.
  const isListed = isPartial && subpath !== "";
  const wanted = [tip, ...isListed ? ["--", subpath] : []];
  const total = Number(await run(["rev-list", "--count", ...wanted]));
  const log = (args: readonly string[], heard?: (count: number) => void) => readLog(root, [...isPartial ? GIT_LOG_ARGUMENTS.filter((one) => one !== "--numstat" && one !== "-M") : GIT_LOG_ARGUMENTS, ...args, ...wanted], commitUrl, heard);
  const [commits, beginnings] = await Promise.all([log([`--max-count=${most}`], onCommits), total > most ? log([`--skip=${Math.max(most, total - FIRST_COMMITS)}`]) : []]);
  // Where a shallow clone was cut off, a commit looks as if it had made every file.
  for (const commit of commits) if (isPartial || cutOff.has(commit.sha)) delete commit.files;
  const isNear = ({ files }: HistoryCommit) => isListed || !subpath || files?.some(({ path, previousPath = "" }) => path.startsWith(prefix) || previousPath.startsWith(prefix));
  const { sessions, missing } = await readRequests(repository, commits.filter((commit) => checkpointIds(commit.message).length > 0 && isNear(commit)).slice(0, MOST_RECORDS));
  const complete = !cutOff.size && commits.length === total;
  return { home, subpath, history: {
    commits, complete, ...(isListed ? { folder: subpath } : {}), ...(beginnings.length ? { beginnings } : {}), discussions: [], releases: parseGitTags(tags), sessions, readAt: new Date(now()).toISOString(),
    ...(gitHub ? { accounts: "https://github.com/" } : {}),
    gaps: [
      ...(complete ? [] : [commitGap({ latest: commits.length, first: beginnings.length, total: cutOff.size ? null : total })]),
      ...(isPartial ? ["This is a partial clone, which leaves out the older versions of its files."] : []),
      "It was read from a folder, which keeps the commits and not what people said in issues and pull requests.",
      ...(missing.length ? [`${missing.length === 1 ? "One of the commits names" : `${missing.length} of the commits name`} a recorded session that is not on this computer.`] : []),
    ],
  } };
}

/** The commits at which a shallow clone was cut off. */
async function cutOffIn({ root, run }: GitRepository): Promise<ReadonlySet<string>> {
  if ((await run(["rev-parse", "--is-shallow-repository"])).trim() !== "true") return new Set();
  const list = await readFile(resolve(root, (await run(["rev-parse", "--git-path", "shallow"])).trim()), "utf8");
  return new Set(list.split("\n").filter(Boolean));
}

/** Takes in what git prints as it comes, because a long history is more than one text can hold. */
function readLog(root: string, args: readonly string[], commitUrl: (sha: string) => string | null, heard?: (count: number) => void): Promise<HistoryCommit[]> {
  return new Promise((done, fail) => {
    const child = spawn("git", ["-C", root, "--no-pager", "--literal-pathspecs", ...args], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true, env: { ...process.env, LC_ALL: "C", GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" } });
    const parser = createGitLogParser({ commitUrl });
    let complaint = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => { parser.push(chunk); heard?.(parser.count); });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => { complaint = `${complaint}${chunk}`.slice(0, 1000); });
    child.on("error", fail).on("close", (status) => status === 0 ? done(parser.end()) : fail(new Error(complaint.trim().split("\n")[0]?.replace(/^(?:fatal|error): /, "") || "git could not read the history.")));
  });
}

/* ── What the terminal and the page say alike ────────────────────────────── */

/** Whoever did something in the last four months of the record is around. */
const AROUND = 120 * 86_400_000;
/** What somebody did who is not around any more. */
const ROLES_BEFORE: Readonly<Record<StoryRole, string>> = { started: "started it", maintains: "looked after it", reviews: "reviewed changes", writes: "wrote code", documents: "wrote documentation", reports: "reported problems" };

const flat = (text: string) => text.replace(/\s+/g, " ").trim();
const month = (date: string) => monthOf(Date.parse(date));
/** "April 2010 to June 2012". The end is where the next stretch begins, so it is not part of this one. */
const monthsOf = (from: string, to: string) => { const [first, last] = [month(from), monthOf(Math.max(Date.parse(from), Date.parse(to) - 1))]; return first === last ? first : `${first} to ${last}`; };
const counted = (count: number, one: string, many = `${one}s`) => `${count.toLocaleString("en-GB")} ${count === 1 ? one : many}`;

/** What the story was read from, and how far back. */
function reachOf({ coverage: { commits, pulls, issues, complete, from, to } }: CodebaseStory, { kind, subpath }: CodebaseIndex["repo"]): string {
  const { change, changes } = FORGES[isForge(kind) ? kind : "github"];
  const read = [`${counted(commits, "commit")}${subpath ? " to this folder" : ""}`, ...(pulls ? [counted(pulls, change, changes)] : []), ...(issues ? [counted(issues, "issue")] : [])];
  return `Read from ${listed(read)}${from && to ? `, ${month(from) === month(to) ? month(from) : `${month(from)} to ${month(to)}`}` : ""}${complete ? ", back to the first" : ""}.`;
}

/** The people in the order they came, which puts nobody above anybody, and the programs apart from them. */
function whoMakes({ people, coverage, readAt }: CodebaseStory) {
  const end = Date.parse(coverage.to ?? readAt);
  const persons = people.filter(({ kind }) => kind === "person");
  const isAround = ({ latest }: StoryPerson) => latest === null || end - Date.parse(latest) < AROUND;
  return { around: persons.filter(isAround), earlier: persons.filter((one) => !isAround(one)), agents: people.filter(({ kind }) => kind === "agent"), bots: people.filter(({ kind }) => kind === "bot") };
}
/** "started it, looks after it and writes code and documentation", with a space before it. */
function rolesOf({ roles }: StoryPerson, words: Readonly<Record<StoryRole, string>> = ROLES): string {
  const isBoth = roles.includes("writes") && roles.includes("documents");
  const said = roles.flatMap((role) => isBoth && role === "documents" ? [] : isBoth && role === "writes" ? `${words.writes} and documentation` : words[role]);
  return said.length ? ` ${listed(said)}` : "";
}
const byPrograms = (agents: readonly string[], bots: readonly string[]) => [
  ...(agents.length ? [`Some of it was written with AI coding agents, which commits name as authors or co-authors: ${listed(agents)}.`] : []),
  ...(bots.length ? [`Automated accounts keep parts of it up to date: ${listed(bots)}.`] : []),
];

/** How much of what was written stands behind a turning point. */
const telling = ({ problem, reasons, turnedDown }: StoryMoment) => (problem ? 1 : 0) + reasons.flatMap(({ quotes }) => quotes).length * 0.4 + turnedDown.length * 0.6;
/** What `keating codebase diff` calls the change that has most to say. Only GitHub gives pull requests a number, and a folder knows none of them. */
export function changeToSee({ moments }: CodebaseStory, inFolder: boolean): string | null {
  const names = [...moments].sort((a, b) => telling(b) - telling(a)).flatMap(({ change, sources }) => {
    if (change && "pull" in change && typeof change.pull === "number" && !inFolder) return String(change.pull);
    const commit = change && "commit" in change ? change.commit : sources.find((id) => id.startsWith("commit:"))?.slice("commit:".length);
    return commit ? shortId(commit) : [];
  });
  return names[0] ?? null;
}

/* ── In the terminal ─────────────────────────────────────────────────────── */

const SHOWN = { people: 8, before: 5, threads: 4, issues: 3, foundations: 5, owners: 4 };
/** Turning points that are told at least, over all chapters. */
const LEAST_POINTS = 8;
const LONGEST_QUOTE = 240;
/** What was said, with "…" where a terminal has no room for the rest. */
const inShort = (text: string) => text.length > LONGEST_QUOTE ? `${text.slice(0, Math.max(LONGEST_QUOTE / 2, text.lastIndexOf(" ", LONGEST_QUOTE)))} …` : text;

export function tellStory(story: CodebaseStory, repo: CodebaseIndex["repo"], { strong, wrap }: Voice): string[] {
  const { purpose, eras, moments, threads, direction, foundations, takingPart, coverage } = story;
  const sources = new Map(story.sources.map((source) => [source.id, source]));
  const people = new Map(story.people.map((person) => [person.id, person.name]));
  const part = (title: string, lines: readonly string[]) => lines.length ? ["", strong(title), ...lines] : [];
  const said = (text: string, indent: string, label = "") => wrap(`${label}“${inShort(flat(text))}”`, indent);
  /** One of a list. */
  const item = (text: string, indent = "  ") => wrap(text, `${indent}  `).map((line, at) => at ? line : `${indent}- ${line.trimStart()}`);
  const issue = (id: string) => { const { title, url } = sources.get(id)!; return [...item(title), ...(url ? [`    ${url}`] : [])]; };
  const more = (all: readonly unknown[], shown: number) => all.length > shown ? [`  And ${all.length - shown} more.`] : [];

  const point = ({ title, date, problem, reasons, turnedDown }: StoryMoment) => {
    const reason = reasons.flatMap(({ quotes }) => quotes)[0];
    return [...item(`${month(date)}: ${title}`, "    "), ...(problem ? said(asShown(problem), "      ", "The problem: ") : reason ? said(asShown(reason), "      ") : turnedDown[0] ? said(asShown(turnedDown[0]), "      ", "Turned down: ") : [])];
  };
  /** Of a run of changes that is called after one of them, only what was said of that one fits here, where no name stands beside a quote. */
  const wordsFor = ({ title, changes, reasons }: StoryThread) => {
    const isIts = (id: string) => likeness(sources.get(id)?.title ?? "", title) >= 0.6;
    const quotes = reasons.flatMap((reason) => reason.quotes);
    return (changes.some(isIts) ? quotes.find(({ source }) => isIts(source)) : quotes[0])?.text;
  };
  const each = Math.max(2, Math.ceil(LEAST_POINTS / Math.max(1, eras.length)));
  const chapters = eras.flatMap(({ from, to, title, summary, moments: ids }, at) => {
    const best = new Set(moments.filter(({ id }) => ids.includes(id)).sort((a, b) => telling(b) - telling(a)).slice(0, each));
    return [...(at ? [""] : []), ...wrap(`${monthsOf(from, to)}: ${title}`, "  "), ...wrap(/^.+?\.(?=\s|$)/s.exec(summary)?.[0] ?? summary, "    "), ...moments.filter((moment) => best.has(moment)).flatMap(point)];
  });

  const { around, earlier, agents, bots } = whoMakes(story);
  const areas = ({ areas }: StoryPerson) => areas.length ? ` Knows ${listed(areas.slice(0, 3).map((path) => path === "." ? "the top folder" : path))}.` : "";
  // Whoever began it is worth knowing, however long ago that was.
  const before = [...earlier].sort((a, b) => Number(b.roles.includes("started")) - Number(a.roles.includes("started")));
  const named = before.slice(0, SHOWN.before).map(({ name, roles }) => roles.includes("started") ? `${name}, who started it` : name);
  const { guide, conduct, decisions, owners, firstIssues } = takingPart;
  const now = threads.some(({ open }) => open) ? threads.filter(({ open }) => open) : threads.slice(0, 2);

  return [
    strong(`The story of ${titleOfSubject(repo)}`), ...wrap(reachOf(story, repo)),
    ...part("Why it exists", purpose.flatMap(({ text }) => said(text, "  "))),
    ...part("How it got here", chapters),
    ...part("Who makes it", [
      ...around.slice(0, SHOWN.people).flatMap((one) => item(`${one.name}${rolesOf(one)}.${areas(one)}`)), ...more(around, SHOWN.people),
      ...(before.length ? wrap(`${around.length ? "Before them" : "Nobody has worked on it lately. Before that"}: ${listed([...named, ...(before.length > named.length ? [`${before.length - named.length} more`] : [])])}.`, "  ") : []),
      ...byPrograms(agents.map(({ name }) => name), bots.map(({ name }) => name)).flatMap((text) => wrap(text, "  ")),
    ]),
    ...part("What is happening now", [
      ...direction.parts.flatMap(({ module, text }) => item(`${module === "." ? "The top folder" : module}: ${text}`)),
      ...now.slice(0, SHOWN.threads).flatMap((thread) => { const { title, from, to, open } = thread; const reason = wordsFor(thread); return [...item(`${title}, ${open ? "since" : "finished in"} ${month(open ? from : to)}`), ...(reason ? said(reason, "    ") : [])]; }),
    ]),
    ...part("What comes next", [
      ...direction.planned.flatMap(({ text }) => said(text, "  ")),
      ...(direction.wanted.length ? ["  What people ask for most:", ...direction.wanted.slice(0, SHOWN.issues).flatMap(issue)] : []),
    ]),
    ...part("What it rests on", [...foundations.slice(0, SHOWN.foundations).flatMap(({ id, title, url }) => [...item(title ?? id), `    ${url}`]), ...more(foundations, SHOWN.foundations)]),
    ...part("Joining in", [
      ...(guide ? wrap(`Read ${guide} before you change anything.`, "  ") : []), ...(conduct ? wrap(`${guide ? "People here have agreed to" : "Read"} ${conduct}.`, "  ") : []),
      ...(decisions ? said(decisions.text, "  ", "How decisions are made: ") : []),
      ...owners.slice(0, SHOWN.owners).flatMap(({ paths, people: ids }) => item(`${paths}: ${listed(ids.map((id) => people.get(id)!))}`)), ...more(owners, SHOWN.owners),
      ...(firstIssues.length ? ["  Good to begin with:", ...firstIssues.slice(0, SHOWN.issues).flatMap(issue)] : []),
    ]),
    ...part("What is missing", coverage.gaps.flatMap((gap) => item(gap))),
  ];
}

/* ── On the page ─────────────────────────────────────────────────────────── */

const MOST_FILES = 5;
const MOST_CHANGES = 8;
const PLAYED = [["raised", "Raised by"], ["made", "Made by"], ["reviewed", "Reviewed by"], ["discussed", "Discussed with"]] as const;

export interface StoryPageOptions extends PageOptions {
  /** Where a change can be seen on the forge; null for one that is nowhere but here. */
  change(change: StoryChange): string | null;
}

/** The whole story. Whatever nobody wrote down is marked as a guess, and the questions stand apart from their answers. */
export function storyToMarkdown(story: CodebaseStory, { repo }: Pick<CodebaseIndex, "repo">, questions: readonly CodebaseQuestion[], options: StoryPageOptions): string {
  const { purpose, eras, moments, threads, direction, foundations, takingPart, coverage, readAt } = story;
  const sources = new Map(story.sources.map((source) => [source.id, source]));
  const people = new Map(story.people.map((person) => [person.id, person]));
  const names = (ids: readonly string[]) => listed([...new Set(ids)].map((id) => { const { name, url } = people.get(id)!; return linked(name, url); }));
  const list = (all: readonly string[]) => all.length > 0 && all.map((one) => `- ${one}`).join("\n");
  const parts = (paths: readonly string[]) => listed(paths.map((path) => path === "." ? "the top folder" : code(path)));
  const file = (path: string) => { const url = options.link({ path, sha: repo.sha, startLine: 1, endLine: 1 }); return url ? linked(path, url.replace(/#.*$/, "")) : code(path); };
  /** Where a source stands: the lines of a file in the repository, or its title and its page. A recorded request has no title but its own words. */
  const origin = ({ kind, title, url, citation }: StorySource) => kind === "session" ? linked("What was asked for in a recorded session", url) : citation ? linked(`${citation.path}, ${lineWords(citation.startLine, citation.endLine)}`, options.link(citation)) : linked(title, url);
  const entry = (id: string) => { const source = sources.get(id)!; return `${origin(source)}${source.date ? `, ${dayOf(source.date)}` : ""}`; };
  const quote = ({ source, ...words }: StoryQuote) => { const { by } = sources.get(source)!; return `> “${prose(flat(asShown(words)))}”\n>\n> ${entry(source)}${by ? `, ${prose(people.get(by)!.name)}` : ""}`; };
  const because = ({ text, basis, quotes }: StoryReason) => [`${basis === "inferred" ? "*Keating's guess:* " : ""}${prose(text)}`, ...quotes.map(quote)];

  const point = ({ title, date, problem, reasons, turnedDown, people: played, paths, change }: StoryMoment) => {
    const page = change && options.change(change);
    return [
      `#### ${prose(title)}`,
      `${dayOf(date)}. ${PLAYED.flatMap(([part, words]) => { const ids = played.filter((one) => one.part === part).map(({ person }) => person); return ids.length ? [`${words} ${names(ids)}.`] : []; }).join(" ")}`.trim(),
      ...(problem ? ["What led to it:", quote(problem)] : []), ...reasons.flatMap(because),
      ...(turnedDown.length ? ["What was turned down:", ...turnedDown.map(quote)] : []),
      [
        paths.length > 0 && `Files that carry it today: ${listed([...paths.slice(0, MOST_FILES).map(file), ...(paths.length > MOST_FILES ? [`${paths.length - MOST_FILES} more`] : [])])}.`,
        change && `See all of it: ${page ? linked(changeName(repo.kind, change), page) : "commit" in change ? `\`git show ${shortId(change.commit)}\`` : prose(changeName(repo.kind, change))}.`,
      ].filter(Boolean).join(" "),
    ];
  };

  const { around, earlier, agents, bots } = whoMakes(story);
  const here = coverage.complete ? "Here" : "In the record";
  const about = (one: StoryPerson) => `**${linked(one.name, one.url)}**${rolesOf(one)}.${one.areas.length ? ` Knows ${parts(one.areas)}.` : ""}${one.since ? ` ${here} since ${month(one.since)}.` : ""}`;
  const aboutBefore = (one: StoryPerson) => { const [first, last] = [one.since, one.latest].map((date) => date && month(date)); return `**${linked(one.name, one.url)}**${rolesOf(one, ROLES_BEFORE)}.${first && last ? ` ${here} ${first === last ? `in ${first}` : `from ${first} to ${last}`}.` : ""}`; };
  const { guide, conduct, decisions, owners, firstIssues } = takingPart;
  const inChapters = new Set(eras.flatMap(({ moments: ids }) => ids));

  return page([
    `# The story of ${repo.subpath ? `${code(repo.subpath)} in ` : ""}${code(repo.name)}`,
    `${repo.dirty ? "The files as they were when this was written, with changes that were not committed." : `Commit \`${shortId(repo.sha)}\`${repo.committedAt ? ` of ${dayOf(repo.committedAt)}` : ""}.`} ${reachOf(story, repo)} Put together on ${dayOf(readAt)}.`,
    "The words in quote marks were written by the people who were there, and under each of them stands where. The rest is Keating's. Where it found no reason in what they wrote, it says what the change itself suggests, and calls that a guess.",
    ...(purpose.length ? ["## Why it exists", ...purpose.map(quote)] : []),
    ...(eras.length || moments.length ? ["## How it got here"] : []),
    ...eras.flatMap(({ title, from, to, summary, moments: ids, joined }) => [
      `### ${prose(title)}`, `*${monthsOf(from, to)}.* ${prose(summary)}`, joined.length > 0 && `First seen here: ${names(joined)}.`,
      ...moments.filter(({ id }) => ids.includes(id)).flatMap(point),
    ]),
    ...moments.filter(({ id }) => !inChapters.has(id)).flatMap(point),
    ...(around.length || earlier.length ? ["## Who makes it", list(around.map(about)), ...(earlier.length ? ["### Who worked on it before", list(earlier.map(aboutBefore))] : [])] : []),
    ...byPrograms(agents.map(({ name }) => prose(name)), bots.map(({ name }) => prose(name))),
    ...(threads.length || direction.parts.length ? ["## What is happening now", list(direction.parts.map(({ module, text }) => `${module === "." ? "The top folder" : code(module)}: ${prose(text)}`))] : []),
    ...threads.flatMap(({ title, from, to, open, people: ids, modules, reasons, changes }) => [
      `### ${prose(title)}`,
      `${open ? `Going on since ${month(from)}.` : `Finished in ${month(to)}.`}${ids.length ? ` ${names(ids)}${modules.length ? `, in ${parts(modules)}` : ""}.` : modules.length ? ` In ${parts(modules)}.` : ""}`,
      ...reasons.flatMap(because), list([...changes.slice(0, MOST_CHANGES).map(entry), ...(changes.length > MOST_CHANGES ? [`${changes.length - MOST_CHANGES} more`] : [])]),
    ]),
    ...(direction.planned.length || direction.wanted.length ? ["## What comes next", ...direction.planned.map(quote), ...(direction.wanted.length ? ["What people ask for most:", list(direction.wanted.map(entry))] : [])] : []),
    ...(foundations.length ? ["## What it rests on", ...foundations.flatMap(({ id, title, url, words, citations }) => [`**${linked(title ?? id, url)}**${words ? `. Around the reference it says: “${prose(flat(words))}”` : ""}`, list(citations.map((citation) => linked(`${citation.path}, ${lineWords(citation.startLine, citation.endLine)}`, options.link(citation))))])] : []),
    ...(guide || conduct || decisions || owners.length || firstIssues.length ? [
      "## Joining in",
      [guide && `Read ${file(guide)} before you change anything.`, conduct && `${guide ? "People here have agreed to" : "Read"} ${file(conduct)}.`].filter(Boolean).join(" "),
      ...(decisions ? ["How decisions are made:", quote(decisions)] : []),
      ...(owners.length ? ["Who looks after what:", list(owners.map(({ paths, people: ids }) => `${code(paths)}: ${names(ids)}`))] : []),
      ...(firstIssues.length ? ["Good to begin with:", list(firstIssues.map(entry))] : []),
    ] : []),
    ...(coverage.gaps.length ? ["## What is missing", list(coverage.gaps.map(prose))] : []),
    ...(questions.length ? ["# Check yourself", "Answer from memory, without going back to the story. The answers are at the end.", ...exam({ questions }, options)] : []),
  ]);
}
