import type { Passage, PaperQuestion } from "../../../../shared/papers/index.js";
import { checkGameContent, quoted, type GameContent, type GameItem, type GameSkill, type GameSource } from "./content";

/* Feeds the arcade from a paper: the questions that were written for it, each settled by a passage. Its argument is
 * wired in order, its claims are put back beside their evidence, and what it leaves open is kept from what it shows. */

const SKILLS: Partial<Record<PaperQuestion["kind"], GameSkill>> = { passage: "transfer", place: "recall" };

const sourceOf = (passage: Passage | undefined) => passage && { source: { page: passage.page, quote: passage.quote } satisfies GameSource };
const wordsOf = (text: string) => new Set(text.toLowerCase().match(/\p{L}{5,}|\p{N}{2,}/gu));

/** The passage that is about these words. Several stand under one question, and a wrong one would send a learner to the wrong page. */
function passageAbout(passages: readonly Passage[], text: string): Passage | undefined {
  if (passages.length < 2) return passages[0];
  const words = wordsOf(text), shared = passages.map(({ quote }) => [...wordsOf(quote)].filter(word => words.has(word)).length), most = Math.max(...shared);
  return most >= 2 && shared.filter(count => count === most).length === 1 ? passages[shared.indexOf(most)] : undefined;
}

function itemsFrom({ id, kind, question, passages }: PaperQuestion): GameItem[] {
  // A guess made before reading has no wrong answers, and a question about a figure needs the figure.
  if (kind === "predict" || kind === "figure") return [];
  const { prompt, explanation: why, choices = [], items = [], correctAnswer, correctAnswers = [], correctMatches = [] } = question;
  const base = { id: `paper_${id}`, ...(why ? { why } : {}) };
  const labelOf = (id: string | undefined) => choices.find(choice => choice.id === id)?.label ?? "";
  const others = (id: string | undefined) => choices.filter(choice => choice.id !== id).map(choice => choice.label);
  switch (question.kind) {
    // A passage for each step, in their order, or else only the ones that can be told to be about a step.
    case "ordering": return [{
      ...base, type: "sequence", skill: "ordering", prompt, steps: correctAnswers,
      stepSources: correctAnswers.map((step, at) => sourceOf(passages.length === correctAnswers.length ? passages[at] : passageAbout(passages, step))?.source),
    }];
    case "multiple_choice": return [{ ...base, ...sourceOf(passages[0]), type: "choice", skill: SKILLS[kind] ?? "discrimination", prompt, answer: labelOf(correctAnswer), distractors: others(correctAnswer) }];
    case "matching": {
      const wanted = /^Match each [^.]+? with (.+?)\.?$/.exec(prompt)?.[1];
      return items.map((item, at) => ({
        ...base, id: `${base.id}_${at}`, ...sourceOf(passageAbout(passages, `${item} ${labelOf(correctMatches[at])}`)), type: "choice", skill: "discrimination",
        prompt: wanted ? `${quoted(item.replace(/\.?$/, "."))} Which is ${wanted}?` : `${prompt.replace(/[.:\s]+$/, "")}: ${item}`, answer: labelOf(correctMatches[at]), distractors: others(correctMatches[at]),
      }));
    }
    // "It would take another study: …" is a line to proofread. As a slip, the same few words would fit half the cards.
    case "classification": return items.map((item, at) => ({
      ...base, id: `${base.id}_${at}`, ...sourceOf(passageAbout(passages, item)), type: "claim", skill: "discrimination",
      truth: `${labelOf(correctMatches[at])}: ${item}`, falsehoods: others(correctMatches[at]).map(label => `${label}: ${item}`),
    }));
    // Several right answers at once have no place on any board.
    case "multi_select": return [];
  }
}

/** The questions about a paper as game content. Null when none of them can be played. The topic is the one its other answers are recorded under. */
export function gameContentFromPaper(paper: { key: string; title: string }, questions: readonly PaperQuestion[]): GameContent | null {
  return checkGameContent({ id: `paper:${paper.key}`, title: paper.title.slice(0, 200), topic: paper.title.slice(0, 200), origin: "paper", items: questions.flatMap(itemsFrom) });
}
