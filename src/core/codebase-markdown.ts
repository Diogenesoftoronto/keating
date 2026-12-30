/** A tour, a set of questions and a change as Markdown, to read anywhere. Text that came from a repository is never taken for Markdown. */
import {
  aboutOf, asShown, languageOfPath, plainText,
  type ChangeWalkthrough, type Citation, type CodebaseIndex, type CodebaseQuestion, type CodebaseTour, type QuestionBank, type QuestionCode, type QuestionQuote,
} from "../../shared/codebase/index.js";
import { nameWords, type ChangeReason } from "./codebase-why.js";

export interface PageOptions {
  /** The address of some lines on the repository's forge; null when they are nowhere but here. */
  link(citation: Pick<Citation, "path" | "startLine" | "endLine" | "sha">): string | null;
}

/**
 * Sentences in which backticks mark code and nothing else has a meaning. A
 * Markdown reader takes a backtick beside another one for the start of something
 * longer, so only one that stands alone marks code here, and all others are
 * characters. The start of the text is no heading and no list either.
 */
export const prose = (text: string) => plainText(text).trim().replace(/\s*\n\s*/g, " ").split(/((?<!`)`[^`]+`(?!`))/)
  .map((part, at) => at % 2 ? part : part.replace(/[\\`*[\]<~]|(?<!\w)_|_(?!\w)/g, "\\$&")).join("")
  .replace(/^[#>+-]/, "\\$&").replace(/^(\d+)(?=[.)])/, "$1\\");

/** Characters as numbers, which no Markdown reader takes for anything but themselves. */
const asNumbers = (text: string, which: RegExp) => text.replace(which, (one) => `&#${one.charCodeAt(0)};`);

/** A name or a path as code. One with a backtick in it, which hardly any has, stands as plain text. */
export function code(text: string): string {
  const plain = plainText(text).replace(/\s+/g, " ");
  return plain.includes("`") ? asNumbers(plain, /[!-/:-@[-`{-~]/g) : `\`${plain}\``;
}

export function block(text: string, path: string): string {
  // Longer than any run of backticks inside, so that the text cannot end it.
  const fence = "`".repeat(Math.max(2, ...(text.match(/`+/g) ?? []).map((run) => run.length)) + 1);
  return `${fence}${languageOfPath(path) ?? ""}\n${plainText(text).replace(/\n+$/, "")}\n${fence}`;
}

export const lineWords = (startLine: number, endLine: number) => endLine > startLine ? `lines ${startLine} to ${endLine}` : `line ${startLine}`;
export const shortId = (sha: string) => sha.slice(0, 7);
export const dayOf = (date: string) => new Date(date).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

export function place(citation: Pick<Citation, "path" | "startLine" | "endLine" | "sha">, { link }: PageOptions): string {
  const words = `${code(citation.path)}, ${lineWords(citation.startLine, citation.endLine)}`;
  const url = link(citation);
  return url ? `[${words}](${address(url)})` : words;
}

/** An address that no character of it can end early. */
const address = (url: string) => url.replace(/[\s()<>\\]/g, (one) => `%${one.charCodeAt(0).toString(16).padStart(2, "0")}`);

/** Words that lead to an address on the web, and stay words when it is none. Some readers undo `\\[` between the brackets of a link, so there it is written as a number. */
export const linked = (words: string, url: string | null) => url && /^https?:\/\//.test(url) ? `[${prose(words).replace(/\\([[\]])/g, (_, one: string) => asNumbers(one, /./))}](${address(url)})` : prose(words);

/** What somebody wrote, with where it stands when that is known. */
export function quoted({ title, url = null, date = null, ...words }: Pick<QuestionQuote, "text"> & Partial<QuestionQuote>): string {
  const said = `> “${prose(asShown(words).replace(/\s+/g, " ").trim())}”`;
  return title === undefined ? said : `${said}\n>\n> ${linked(title, url)}${date ? `, ${dayOf(date)}` : ""}`;
}

export const page = (parts: ReadonlyArray<string | false | null | undefined>) => `${parts.filter(Boolean).join("\n\n")}\n`;

export function tourToMarkdown(tour: CodebaseTour, index: CodebaseIndex, options: PageOptions): string {
  const { repo } = index;
  const order = new Map(tour.stops.map(({ id }, at) => [id, at + 1]));
  const what = aboutOf(index);
  return page([
    `# A tour of ${repo.subpath ? `${code(repo.subpath)} in ` : ""}${code(repo.name)}`,
    what && prose(what),
    `${repo.dirty ? "The files as they were when this was written, with changes that were not committed." : `Commit \`${shortId(repo.sha)}\`${repo.committedAt ? ` of ${dayOf(repo.committedAt)}` : ""}.`} The ${tour.stops.length} stops build on each other, so take them in order.`,
    ...tour.stops.flatMap((stop, at) => [
      `## ${at + 1}. ${prose(stop.title)}`,
      place({ ...stop, sha: repo.sha }, options),
      prose(stop.why),
      stop.excerpt && block(stop.excerpt, stop.path),
      stop.next.length > 0 && ["Where this leads:", "", ...stop.next.map(({ to, via, line }) => `- Stop ${order.get(to)}: ${prose(via)}${line ? `, line ${line}` : ""}`)].join("\n"),
    ]),
  ]);
}

export const KINDS: Readonly<Record<string, string>> = { locate: "Find it", structure: "How it fits together", trace: "Follow a call", read: "Read it closely", "bug-hunt": "Find the mistake", why: "Why it is so" };
export const letter = (at: number) => String.fromCharCode(65 + at);

/** Lines of code with the numbers they have in their file. */
export function numbered({ text, startLine }: Pick<QuestionCode, "text" | "startLine">): string {
  const lines = text.split("\n");
  return lines.map((line, row) => `${String(startLine + row).padStart(String(startLine + lines.length).length)}  ${line}`).join("\n");
}

export function ask({ question, code, kind }: CodebaseQuestion): Array<string | false> {
  const { prompt, choices = [], items = [] } = question;
  const shown = code && block(numbered(code), code.path);
  const listed = (all: readonly string[]) => all.map((label) => `- ${prose(label)}`).join("\n");
  return [
    prose(prompt), shown ?? false,
    ...(kind === "bug-hunt" ? ["Write down the number of the line."]
      : question.kind === "ordering" ? [listed(items)]
      : question.kind === "matching" ? [listed(items), choices.map(({ label }, at) => `${letter(at)}. ${prose(label)}`).join("  \n")]
      : [choices.map(({ label }, at) => `${letter(at)}. ${prose(label)}`).join("  \n")]),
  ];
}

/** The right answer, why it is right, and what settles it: lines of the code, or the words of whoever wrote it. */
export function solve({ question, citations, quotes = [], kind }: CodebaseQuestion, options: PageOptions): string {
  const { choices = [], items = [], correctAnswer, correctAnswers = [], correctMatches = [], explanation = "" } = question;
  const named = (id: string | undefined) => { const found = choices.findIndex((choice) => choice.id === id); return `${letter(found)}: ${prose(choices[found]?.label ?? "")}`; };
  const right = kind === "bug-hunt" ? `Line ${correctAnswer?.slice(1)}`
    : question.kind === "ordering" ? correctAnswers.map(prose).join(", then ")
    : question.kind === "matching" ? items.map((item, one) => `${prose(item)} is ${letter(choices.findIndex(({ id }) => id === correctMatches[one]))}`).join(", ")
    : question.kind === "multi_select" ? choices.filter(({ id }) => correctAnswers.includes(id)).map(({ id }) => named(id)).join("; ") : named(correctAnswer);
  return [`${right}  \n${prose(explanation)}${citations.length ? `  \nProof: ${citations.map((citation) => place(citation, options)).join("; ")}` : ""}`, ...quotes.map(quoted)].join("\n\n");
}

/** The questions first and all answers after them, so that nobody reads one by accident. */
export function exam(bank: { questions: readonly CodebaseQuestion[] }, options: PageOptions): Array<string | false> {
  return [
    ...bank.questions.flatMap((one, at) => [`### ${at + 1}. ${KINDS[one.kind] ?? one.kind} (${one.difficulty})`, ...ask(one)]),
    "## Answers",
    ...bank.questions.map((one, at) => `**${at + 1}.** ${solve(one, options)}`),
  ];
}

export function quizToMarkdown(bank: QuestionBank, options: PageOptions): string {
  const { name, sha } = bank.repo;
  return page([
    `# Questions about \`${name}\``,
    `${bank.questions.length} question${bank.questions.length === 1 ? "" : "s"} about commit \`${shortId(sha)}\`. Lines of the code settle every one of them. The answers are at the end, with the lines that prove them.`,
    "## Questions",
    ...exam(bank, options),
  ]);
}

/** What people wrote about why a change was made. In quote marks, words that begin like a heading or a list stay words. */
function reasonOf({ commit, said, turnedDown, silence, guess, links }: ChangeReason): Array<string | false> {
  const quote = (text: string) => `> “${prose(text.replace(/\s+/g, " "))}”`;
  return [
    ...said.flatMap((words) => [`${prose(nameWords(words, commit))}:`, ...words.quotes.map(quote)]),
    ...(turnedDown.length ? ["What was turned down:", ...turnedDown.map(quote)] : []),
    silence !== null && prose(silence), guess !== null && `Keating's guess: ${prose(guess)}`,
    links.length > 0 && links.map(({ label, url }) => `[${prose(label)}](${url})`).join(", "),
  ];
}

/** A change as it was told, with its questions. `title` names it: "Pull request #12: Retry failed requests". `why` is null where no one reason is behind it. */
export function changesToMarkdown(walkthrough: ChangeWalkthrough, bank: QuestionBank, title: string, why: ChangeReason | null, options: PageOptions): string {
  const { steps, summary } = walkthrough;
  return page([
    `# ${prose(title)}`, ...(why ? ["## Why it was made", ...reasonOf(why), "## What it did"] : []), prose(summary),
    ...steps.flatMap(({ title: name, what, why, before, after, excerpts }, at) => [
      `## ${at + 1}. ${prose(name)}`, prose([what, why].filter(Boolean).join(" ")),
      ...(before && excerpts.before ? [`Before: ${place(before, options)}`, block(excerpts.before, before.path)] : []),
      ...(after && excerpts.after ? [`${before && excerpts.before ? "After" : "Now"}: ${place(after, options)}`, block(excerpts.after, after.path)] : []),
    ]),
    ...(bank.questions.length ? ["# Check yourself", "The answers are at the end.", ...exam(bank, options)] : []),
  ]);
}
