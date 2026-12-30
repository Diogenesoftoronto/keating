import type { Citation, CodebaseQuestion } from "../../../../shared/codebase/index.js";
import { repositoryTopic, type NamedRepo } from "../codebase/topic";
import { checkGameContent, type GameContent, type GameItem, type GameSkill } from "./content";

/* Feeds the arcade from a lesson about a code repository: the questions its index proves by lines. Calls and
 * imports are wired in order, a changed line is a misprint to find, and what is defined where is recalled. */

/** What each kind of question exercises, unless it asks for an order. */
const SKILLS: Record<CodebaseQuestion["kind"], GameSkill> = {
  locate: "recall", structure: "recall", trace: "ordering", read: "transfer", "bug-hunt": "discrimination", why: "discrimination",
};

const sourceOf = (cited: Citation | undefined) => cited ? { source: { path: cited.path, lines: [cited.startLine, cited.endLine] as const } } : {};

function itemsFrom({ id, kind, question, citations, code, mutation }: CodebaseQuestion): GameItem[] {
  const base = { id: `repo_${id}`, skill: question.kind === "ordering" ? "ordering" : SKILLS[kind], ...sourceOf(citations[0]), ...(question.explanation ? { why: question.explanation } : {}) } as const;
  if (code && mutation) {
    return [{ ...base, type: "fault", format: "code", lines: code.text.split("\n"), wrong: mutation.line - code.startLine, fix: mutation.original, firstLine: code.startLine }];
  }
  // A board does not show the lines that come with a question: only one that says in words which line it is about can do without them.
  if (code && !/ on line \d+ of `/.test(question.prompt)) return [];
  const { prompt, choices = [], items = [], correctAnswer, correctAnswers = [], correctMatches = [] } = question;
  const choice = (id: string, prompt: string, right: string | undefined): GameItem => ({
    ...base, id, type: "choice", prompt, answer: choices.find(item => item.id === right)?.label ?? "", distractors: choices.filter(item => item.id !== right).map(item => item.label),
  });
  switch (question.kind) {
    case "ordering": return [{ ...base, type: "sequence", prompt, steps: correctAnswers }];
    case "multiple_choice": return [choice(base.id, prompt, correctAnswer)];
    // Each pair is a question of its own, settled in the file it names when the question cites that one.
    case "matching": return items.map((item, at) => ({
      ...choice(`${base.id}_${at}`, `${prompt.replace(/[.:\s]+$/, "")}: ${item}`, correctMatches[at]),
      ...sourceOf(citations.find(({ path }) => path.endsWith(item.replace(/`/g, ""))) ?? citations[0]),
    }));
    // Several right answers at once have no place on any board.
    case "multi_select": return [];
  }
}

/** The questions about a repository, or about one part of it, as game content. Null when none of them can be played. */
export function gameContentFromRepository(repo: NamedRepo, questions: readonly CodebaseQuestion[]): GameContent | null {
  const name = repo.owner ? `${repo.owner}/${repo.name}` : repo.name;
  // The topic is the one the practice page records its answers under.
  return checkGameContent({ id: `repository:${name}`, title: name, topic: repositoryTopic(repo), origin: "repository", items: questions.flatMap(itemsFrom) });
}
