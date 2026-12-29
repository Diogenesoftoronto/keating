/**
 * Questions about a paper nobody has prepared. They come from how it is built:
 * which section holds a sentence, the order of the argument, which figure shows
 * what. They tell whether someone read it with attention, not whether they
 * understood it, and the page says so.
 */
import { seededRandom, shuffled } from "../codebase/hash.js";
import { sentencesOf } from "./passage.js";
import { readFigures, sectionBlocks } from "./sections.js";
import type { PaperPage, PaperQuestion, PaperSection, Passage } from "./types.js";

interface Sentence extends Passage { section: number }

/** Sentences that point elsewhere, or that say which section they are from. */
const POINTS_AWAY = /\b(?:section|figure|fig\.|table|appendix|above|below|following|previous|next|this paper|here we|we (?:now|first|then|next|describe|discuss|present))\b/i;

/** Sentences of one section that stand on their own and are short enough to choose between. */
function standing(pages: readonly PaperPage[], sections: readonly PaperSection[], index: number): Sentence[] {
  const title = new Set(sections[index]!.title.toLowerCase().match(/\p{L}{4,}/gu) ?? []);
  return sectionBlocks(pages, sections, index).filter(({ block }) => block.kind === "paragraph" && !block.continues).flatMap(({ page, block }) =>
    sentencesOf(block.text).filter((sentence) => sentence.length > 70 && sentence.length < 230 && /^[\p{Lu}“"]/u.test(sentence) && /[.?]["”)]*$/.test(sentence)
      && !POINTS_AWAY.test(sentence) && !/[=≤≥∑∫]|\[\d/.test(sentence)
      && !(sentence.toLowerCase().match(/\p{L}{4,}/gu) ?? []).some((word) => title.has(word))).map((quote) => ({ page, quote, section: index })));
}

const shorten = (text: string, max: number) => text.length <= max ? text : `${text.slice(0, text.lastIndexOf(" ", max - 1)).replace(/[,;:]$/, "")} …`;

/** The same paper always gives the same questions, so an answer still means something on another day. */
export function structureQuestions(key: string, pages: readonly PaperPage[], sections: readonly PaperSection[]): PaperQuestion[] {
  const out: PaperQuestion[] = [];
  const main = sections.flatMap((section, index) => section.back || /^(?:Abstract|Page \d+)$/.test(section.title) ? [] : [index]);
  const sentences = new Map(main.map((index) => [index, shuffled(standing(pages, sections, index), seededRandom(`${key} ${index}`))]));

  for (const index of main) {
    const own = sentences.get(index)![0];
    // Each section's first sentence is kept for its own question, so that no answer has been a wrong choice before.
    const others = shuffled(main.filter((other) => other !== index), seededRandom(`${key} others ${index}`)).flatMap((other) => {
      const spare = sentences.get(other)!.slice(1);
      return spare.length ? [spare[index % spare.length]!] : [];
    }).slice(0, 2);
    if (!own || others.length < 2) continue;
    const choices = shuffled([own, ...others], seededRandom(`${key} choices ${index}`)).map((sentence, at) => ({ id: "abc"[at]!, label: sentence.quote, own: sentence === own }));
    const id = `place-${index}`;
    out.push({
      id, kind: "place", section: index, passages: [{ page: own.page, quote: own.quote }],
      question: {
        id, kind: "multiple_choice", level: "recall", prompt: `Which of these did you read in “${sections[index]!.title}”?`,
        choices: choices.map(({ id: choice, label }) => ({ id: choice, label })), correctAnswer: choices.find((choice) => choice.own)!.id,
        explanation: `It is on page ${own.page}. The other two are from ${others.map((other) => `“${sections[other.section]!.title}”`).join(" and ")}.`,
      },
    });
  }

  const openings = main.flatMap((index): Sentence[] => {
    const first = sectionBlocks(pages, sections, index).find(({ block }) => block.kind === "paragraph" && !block.continues && block.text.length > 80);
    const sentence = first && sentencesOf(first.block.text)[0];
    return first && sentence && sentence.length > 40 ? [{ page: first.page, quote: sentence, section: index }] : [];
  });
  // Five steps are enough to hold in mind; they are spread over the whole paper.
  const steps = openings.length <= 5 ? openings : [0, 1, 2, 3, 4].map((at) => openings[Math.round(at * (openings.length - 1) / 4)]!);
  const items = steps.map((step) => shorten(step.quote, 150));
  if (steps.length > 2 && new Set(items).size === items.length) {
    const mixed = shuffled(items, seededRandom(`${key} order`));
    out.push({
      id: "order", kind: "order", passages: steps.map(({ page, quote }) => ({ page, quote })),
      question: {
        id: "order", kind: "ordering", level: "comprehension", prompt: "Sections open with these sentences. Put them in the order the paper has them.",
        items: mixed.every((item, at) => item === items[at]) ? [...mixed.slice(1), mixed[0]!] : mixed, correctAnswers: items,
        explanation: `The order is ${steps.map((step) => sections[step.section]!.title).join(", ")}.`,
      },
    });
  }

  const figures = readFigures(pages).filter((figure) => figure.caption.length > 30 && !/^(?:table|figure|fig)\b/i.test(figure.caption));
  const shown = shuffled(figures, seededRandom(`${key} figures`)).slice(0, 4);
  const captions = shown.map((figure) => shorten(sentencesOf(figure.caption)[0]!, 150));
  if (shown.length > 2 && new Set(captions).size === captions.length && new Set(shown.map((figure) => figure.label)).size === shown.length) {
    const labels = [...shown].sort((a, b) => a.page - b.page || a.block - b.block).map((figure) => ({ id: figure.label.toLowerCase().replace(/[^a-z0-9]+/g, "-"), label: figure.label }));
    const matches = shown.map((figure) => labels.find((label) => label.label === figure.label)!.id);
    out.push({
      id: "figures", kind: "figure", passages: shown.map((figure) => ({ page: figure.page, quote: sentencesOf(pages[figure.page - 1]!.blocks[figure.block]!.text.slice(-figure.caption.length))[0]! })),
      question: {
        id: "figures", kind: "matching", level: "comprehension", prompt: "Which figure or table shows what each line says?", itemLabel: "What it shows", choiceLabel: "Where", uniqueMatches: true,
        items: captions, choices: labels, correctMatches: matches, correctAnswer: captions.map((caption, at) => `${caption}:${matches[at]}`).join("; "),
        explanation: "Each line is the start of a caption.",
      },
    });
  }
  return out;
}
