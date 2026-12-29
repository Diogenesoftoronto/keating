/**
 * A course as one page, to take with pen and paper: every lesson with the code
 * it is about, the checkpoints apart from the lessons, and all answers at the
 * end. The page cannot see how somebody answers, so it asks them to judge it
 * themselves and claims nothing. Text that came from a repository is never
 * taken for Markdown.
 */
import {
  passMark, studyTime,
  type ArrangeActivity, type BuiltIndex, type ChangeActivity, type ChangeFacts, type ChangeSource, type CodeActivity, type CodebaseCourse, type CourseLesson, type CourseUnit, type StoryPerson, type TraceActivity,
} from "../../shared/codebase/index.js";
import { ask, block, dayOf, KINDS, letter, linked, numbered, page, place, prose, quoted, shortId, solve, type PageOptions } from "./codebase-markdown.js";
import { openRepository, readCommits } from "./codebase-git.js";
import { createLocalSource, findCommit } from "./codebase-source.js";

export interface CoursePageOptions extends PageOptions {
  /** Where to see one commit in full: "[commit `a1b2c3d`](…)", or the command that shows it. */
  commit(sha: string): string;
  /** Where to choose a commit from; null when nothing is known of the past. */
  history: string | null;
}

/** What a step puts to the learner. One without an answer is there to be read. */
interface Posed {
  title: string;
  asks: Array<string | false>;
  answer?: string;
}

const code = (text: string) => `\`${text}\``;
const listed = (all: readonly string[]) => all.map((one) => `- ${one}`).join("\n");
/** Choices with a letter each, one to a line. */
const lettered = (all: readonly string[]) => all.map((one, at) => `${letter(at)}. ${one}`).join("  \n");
const about = (path: string, words: string) => `${code(path)}${words ? `: ${prose(words)}` : ""}`;
const inALine = (parts: readonly string[]) => parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;

function trace({ prompt, steps, end }: TraceActivity, options: PageOptions): Posed {
  return {
    title: "Follow the calls",
    asks: [
      prose(prompt), steps.length > 1 && "Take one step at a time, because each one shows the answer to the one before it.",
      ...steps.flatMap((step, at) => [`**Step ${at + 1}**, in ${code(step.symbol)}`, block(numbered(step.code), step.code.path), lettered(step.choices.map(({ label }) => prose(label)))]),
    ],
    answer: [
      ...steps.map(({ choices, answer, explanation, citation }, at) => { const right = choices.findIndex(({ id }) => id === answer); return `- Step ${at + 1}, ${letter(right)}: ${prose(choices[right]!.label)}. ${prose(explanation)} ${place(citation, options)}`; }),
      `- ${prose(end.note)} ${place(end.citation, options)}`,
    ].join("\n"),
  };
}

function arrange({ prompt, head, tail, blocks, order, explanation, citation }: ArrangeActivity, options: PageOptions): Posed {
  /** Every line of a step carries its letter, so that it is plain where one ends. */
  const marked = (text: string, mark: string) => text ? [text.split("\n").map((line) => `${mark}  ${line}`.trimEnd()).join("\n")] : [];
  return {
    title: "Put it back together",
    asks: [prose(prompt), "Lines with the same letter belong together. The lines without one are where they should be.", block([...marked(head, " "), ...blocks.flatMap(({ text }, at) => marked(text, letter(at))), ...marked(tail, " ")].join("\n"), citation.path)],
    answer: `${order.map((id) => letter(blocks.findIndex((one) => one.id === id))).join(", ")}  \n${prose(explanation)}  \nAs it is written: ${place(citation, options)}`,
  };
}

function change({ change: known }: ChangeActivity, { commit, history }: CoursePageOptions): Posed | null {
  const title = "A real change";
  if (!known) return history === null ? null : { title, asks: [
    `Find a small change that really happened here. ${history} Choose one whose title says what it is about.`,
    "Before you open it, write down which files you think it touched, and what it was for. Then open it and compare.",
  ] };
  const { files } = known;
  const touched = files.flatMap(({ path, touched }, at) => touched ? [`${letter(at)} (${code(path)})`] : []);
  return {
    title,
    asks: ["This change really happened here. From its title alone, which of these files did it touch? Write down as well what you think it was for.", quoted({ text: known.title }), lettered(files.map((file) => about(file.path, file.about)))],
    answer: `${inALine(touched)}  \nSee what it did, and what its author wrote about it: ${commit(known.to)}`,
  };
}

const ROLES: Readonly<Record<StoryPerson["roles"][number], string>> = { started: "started it", maintains: "looks after it", reviews: "reviews changes", writes: "writes code", documents: "writes documentation", reports: "reports problems" };

/** A step as the page puts it; null for one that cannot be done on paper here. */
function pose(activity: CodeActivity, { files }: Pick<BuiltIndex, "files">, options: CoursePageOptions): Posed | null {
  switch (activity.kind) {
    case "read": {
      const { title, why, citation } = activity;
      return { title: prose(title), asks: [place(citation, options), prose(why), block(files.get(citation.path)!.split("\n").slice(citation.startLine - 1, citation.endLine).join("\n"), citation.path)] };
    }
    case "question": return { title: KINDS[activity.question.kind]!, asks: ask(activity.question), answer: solve(activity.question, options) };
    case "trace": return trace(activity, options);
    case "arrange": return arrange(activity, options);
    case "wire": {
      const { nodes, given, missing, prompt } = activity;
      const label = (id: string) => code(nodes.find((node) => node.id === id)!.label);
      return {
        title: "Wire it up",
        asks: [prose(prompt), listed(nodes.map((node) => about(node.label, node.about))), given.length > 0 && `Already drawn: ${inALine(given.map(({ from, to }) => `${label(from)} uses ${label(to)}`))}.`],
        answer: missing.map(({ from, to, citation }) => `${label(from)} uses ${label(to)} (${place(citation, options)})`).join("; "),
      };
    }
    case "impact": {
      const { prompt, candidates, explanation, citation } = activity;
      const reached = candidates.flatMap(({ path, use }, at) => use ? [`${letter(at)} (${place({ ...use, path }, options)})`] : []);
      return {
        title: activity.id.startsWith("covers") ? "What do the tests cover?" : "What would this touch?",
        asks: [prose(prompt), lettered(candidates.map((file) => about(file.path, file.about)))],
        answer: `${inALine(reached)}  \n${prose(explanation)}  \nWhere it is defined: ${place(citation, options)}`,
      };
    }
    case "try": {
      const { symbol, entrypoint, helpers, source, cases, citation } = activity;
      return {
        title: "Try it",
        asks: [
          `Read ${code(symbol)} and write down what it gives back for each of these calls. Then run it, and see whether you were right.`,
          block([helpers, source].filter(Boolean).join("\n\n"), citation.path),
          block(cases.map(({ args }) => `${entrypoint}(${args.map((arg) => JSON.stringify(arg)).join(", ")})`).join("\n"), citation.path),
        ],
        answer: `Running it is the only proof, and this page has not run it. As it is written: ${place(citation, options)}`,
      };
    }
    case "explain": return {
      title: "Say it back", asks: [prose(activity.prompt), "Write a few sentences, as you would tell a colleague. Names are enough, and exact wording is not needed."],
      answer: `A full answer says:\n\n${activity.points.map(({ text, citation, quote }) => [`- ${prose(text)}${citation ? ` (${place(citation, options)})` : ""}`, ...(quote ? [quoted(quote).replace(/^/gm, "  ")] : [])].join("\n\n")).join("\n")}`,
    };
    case "cards": return {
      title: prose(activity.title), asks: ["Say what each of these is, before you look it up.", listed(activity.cards.map(({ front }) => prose(front)))],
      answer: `\n\n${listed(activity.cards.map(({ front, back, citation }) => `${prose(front)}: ${prose(back)}${citation ? ` (${place(citation, options)})` : ""}`))}`,
    };
    case "change": return change(activity, options);
    case "account": {
      const { title, text, basis, quotes, people = [], citation } = activity;
      return { title: prose(title), asks: [
        basis === "inferred" && "*Keating's guess.* Nobody wrote this down. It is read from the changes themselves.", prose(text), ...quotes.map(quoted),
        people.length > 0 && listed(people.map(({ name, url, roles, areas }) => `**${url ? linked(name, url) : prose(name)}** ${inALine(roles.map((role) => ROLES[role]))}${areas.length ? `, and knows ${inALine(areas.map((path) => path === "." ? "the top folder" : code(path)))}` : ""}`)),
        citation && `The code it led to: ${place(citation, options)}`,
      ].filter((one) => one !== null) };
    }
  }
}

const ORDER = ["first", "second", "third", "fourth", "fifth", "sixth"];

/** The whole course. Whatever asks something has a number, and its answer stands under that number at the end. */
export function courseToMarkdown({ title, promise, units }: CodebaseCourse, built: Pick<BuiltIndex, "index" | "files">, options: CoursePageOptions): string {
  const { repo } = built.index;
  const answers: string[] = [];
  let numbers = 0;
  const step = (activity: CodeActivity): Array<string | false> => {
    const posed = pose(activity, built, options);
    if (!posed) return [];
    const { title, asks, answer } = posed;
    if (answer === undefined) return [`#### ${title}`, ...asks];
    numbers += 1;
    answers.push(`**${numbers}.** ${answer}`);
    return [`#### ${numbers}. ${title}`, ...asks];
  };
  const lesson = ({ title, aim, reason, brief, minutes, activities }: CourseLesson, name: string) => {
    const steps = activities.flatMap(step);
    return steps.length ? [`### ${name}: ${prose(title)}`, `${prose(aim)} About ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`, ...(reason ? [prose(reason.text), ...reason.quotes.map(quoted)] : []), brief && `**${prose(brief)}**`, ...steps] : [];
  };
  const checkpoint = ({ checkpoint }: CourseUnit, at: number, name: string) => {
    const { brief, activities } = checkpoint[at]!;
    answers.push(`### ${name}`);
    return [`### ${name}`, `${activities.length} questions. ${passMark(activities.length)} right, without looking anything up, show this unit.`, brief && `**${prose(brief)}**`, ...activities.flatMap(step)];
  };
  const body = units.flatMap((unit, at) => {
    answers.push(`### Unit ${at + 1}`);
    return [
      `## Unit ${at + 1}: ${prose(unit.title)}`, `You will be able to ${prose(unit.outcome)}.`,
      ...unit.lessons.flatMap((one, position) => lesson(one, `Lesson ${at + 1}.${position + 1}`)),
      ...checkpoint(unit, 0, `Checkpoint of unit ${at + 1}`),
    ];
  });
  const more = units.flatMap((unit, at) => unit.checkpoint.slice(1).flatMap((_, position) => checkpoint(unit, position + 1, `Unit ${at + 1}, ${ORDER[position + 1] ?? `${position + 2}th`} checkpoint`)));
  return page([
    `# ${prose(title)}`, prose(promise),
    `A course in ${units.length} ${units.length === 1 ? "unit" : "units"}, ${studyTime(...units)}. ${repo.dirty ? "It is about the files as they were when this was written, with changes that were not committed." : `It is about commit \`${shortId(repo.sha)}\`${repo.committedAt ? ` of ${dayOf(repo.committedAt)}` : ""}.`}`,
    "## How to take it",
    listed([
      "Write each answer down before you look. The answers are at the end, under the same numbers.",
      "Reading is for you. It does not count as knowing.",
      "The checkpoint of a unit decides. Its questions are new to you, and some are about code that the lessons did not open. Answer it without going back to the lessons or the code. When most of it is right, you have shown the unit.",
      "When it is not, go through the lessons again and rest for half a day. Then take the next checkpoint of the unit, which asks other things.",
      "Half a day or more after you have shown a unit, take another of its checkpoints from memory. That is how you find out what stayed.",
      "If you know a part already, take its checkpoint first and skip its lessons.",
      "A page cannot see how you answer. Only you know whether you looked something up.",
    ]),
    "## The units",
    units.map((unit, at) => `${at + 1}. **${prose(unit.title)}**, ${studyTime(unit)}. You will be able to ${prose(unit.outcome)}.`).join("\n"),
    ...body,
    ...(more.length ? ["## More checkpoints", "They ask other things about the same units, for a second try and for later.", ...more] : []),
    "## Answers", "Look here once you have written down your own.", ...answers,
  ]);
}

/** The commits of a folder on this computer and what each of them did. Undefined for one that is in no git repository. */
export async function changesIn(folder: string, ref: string | null): Promise<ChangeSource<ChangeFacts> | undefined> {
  const repository = await openRepository(folder).catch(() => null);
  if (!repository?.head) return undefined;
  return {
    listCommits: createLocalSource(folder, { ref }).listCommits!,
    async readChange({ commit }) {
      const [{ parent }, [read]] = await Promise.all([findCommit(folder, commit), readCommits(repository, [commit])]);
      // The files of a merge are in the commits it brought.
      return { from: parent, to: commit, title: read!.message.split("\n")[0]!, files: read!.files ?? [] };
    },
  };
}
