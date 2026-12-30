/**
 * One question, asked in the way its kind wants to be answered. The quizzes of
 * the tutor ask in dialogs and the pages about a codebase on the page itself;
 * both go through here, so the same question works the same way in either.
 */
import type { HostSurface } from "./host-controller.js";
import type { UiOption, UiQuestion, UiQuestionGroupResponse, UiRowAnswer } from "./learner-contracts.js";

/** Whatever can put a choice or a line to write before the learner. */
export type QuestionSurface = Pick<HostSurface, "presentSelect" | "presentChoices" | "presentInput" | "presentEditor">;
type Words = (text: string) => string;

/** Choices as they are listed: with their ids where these are keys, such as "b", and never with one that is only a name for the machine. */
function choiceOptions(choices: readonly UiOption[]): string[] {
  const shared = (label: string) => choices.filter((choice) => choice.label === label).length > 1;
  return choices.map(({ id, label }) => (id.length <= 2 || shared(label) ? `${id} · ${label}` : label));
}

/** Take the learner through one question, in the way its kind asks for; undefined when they turn away from it. */
export async function askQuestion(surface: QuestionSurface, question: UiQuestion, title: string, words: Words = (text) => text): Promise<UiQuestionGroupResponse | undefined> {
  const { id: questionId, kind, max, min } = question;
  if (kind === "classification" || kind === "matching") {
    const rows = await answerRows(surface, question, title, words);
    return rows && { questionId, type: "rows", rows };
  }
  if (kind === "ordering") {
    const items = await orderItems(surface, question, title, words);
    return items && { questionId, type: "order", items };
  }
  if (question.choices?.length) {
    const optionIds = await selectChoices(surface, question, title);
    return optionIds && { questionId, type: "choice", optionIds };
  }
  if (kind === "blanks" || kind === "fill_in") {
    const answers = await fillBlanks(surface, question, title);
    return answers && { questionId, type: "blanks", answers };
  }
  const range = min === undefined || max === undefined ? undefined : `A number from ${min} to ${max}.`;
  const answer = await surface.presentEditor(title, undefined, range);
  return answer === undefined ? undefined : { questionId, type: "text", answer };
}

/** The blanks of a question, a line for each. Asked again, with what was written, until there are as many lines as blanks. */
async function fillBlanks(surface: QuestionSurface, question: UiQuestion, title: string): Promise<string[] | undefined> {
  const count = question.blanks?.length || 1;
  let written: string | undefined;
  let message = count > 1 ? `Write one line for each of the ${count} blanks.` : undefined;
  while (true) {
    written = await surface.presentEditor(title, written, message);
    if (written === undefined) return undefined;
    const answers = written.split("\n").map((line) => line.trim());
    while (answers.length > count && answers.at(-1) === "") answers.pop();
    if (answers.length === count) return answers;
    message = `That was ${answers.length} line${answers.length === 1 ? "" : "s"}. ${count === 1 ? "The blank takes one." : `Write one for each of the ${count} blanks.`}`;
  }
}

/** The items of a question, picked one after another; the last falls into place by itself. */
async function orderItems(surface: QuestionSurface, question: UiQuestion, title: string, words: Words): Promise<string[] | undefined> {
  const left = [...question.items ?? []];
  const order: string[] = [];
  while (left.length > 1) {
    const options = left.map((item) => words(item));
    const places = [...order.map((item) => words(item)), order.length === 0 ? "What comes first?" : "What comes next?"];
    const chosen = await surface.presentSelect(title, options, places.map((place, index) => `${index + 1}. ${place}`).join("\n"));
    if (chosen === undefined) return undefined;
    order.push(...left.splice(options.indexOf(chosen), 1));
  }
  return [...order, ...left];
}

async function selectChoices(surface: QuestionSurface, question: UiQuestion, title: string, message?: string): Promise<string[] | undefined> {
  const choices = question.choices ?? [];
  const options = choiceOptions(choices);
  if (question.multiSelect || question.kind === "multi_select") {
    const marked = await surface.presentChoices(title, options);
    return marked && choices.filter((_, index) => marked.includes(options[index]!)).map(({ id }) => id);
  }
  const chosen = await surface.presentSelect(title, options, message);
  const choice = chosen === undefined ? undefined : choices[options.indexOf(chosen)];
  return choice && [choice.id];
}

async function answerRows(surface: QuestionSurface, question: UiQuestion, title: string, words: Words): Promise<UiRowAnswer[] | undefined> {
  const items = question.items ?? [];
  const rows: UiRowAnswer[] = [];
  for (const [index, item] of items.entries()) {
    const choices = question.kind === "matching" && question.uniqueMatches !== false
      ? question.choices?.filter((choice) => !rows.some((row) => row.optionId === choice.id)) : question.choices;
    const place = items.length > 1 ? `${index + 1} of ${items.length} · ` : "";
    const options = await selectChoices(surface, { ...question, kind: "choice", multiSelect: false, choices }, title, `${place}${words(item)}`);
    if (!options?.[0]) return undefined;
    let reason: string | undefined;
    if (question.requireReasons) {
      const label = choices?.find((choice) => choice.id === options[0])?.label;
      do {
        reason = await surface.presentInput(`Your reason\n${words(item)}: ${label}`);
        if (reason === undefined) return undefined;
      } while (!reason.trim());
    }
    rows.push({ item, optionId: options[0], ...(reason ? { reason } : {}) });
  }
  return rows;
}
