/**
 * Writes what the arcade can be played on into `desktop/contract/arcade-demos.json` and `arcade-lessons.json`, and the
 * calls of `desktop/contract/rules/arcade.json` that hold the Rust version of its games:
 *
 *   bun desktop/scripts/record-arcade.ts
 *   bun desktop/scripts/record-rules.ts --all arcade
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { gameContentFromPaper } from "../../web/src/keating/arcade/paper-content.ts";
import { gameContentFromRepository } from "../../web/src/keating/arcade/repository-content.ts";
import type { GameContent } from "../../web/src/keating/arcade/content.ts";
import type { HabitLesson } from "../../web/src/keating/habits/lesson.ts";
import * as arcade from "../test/support/arcade.ts";
import { rulePath } from "../test/support/rules.ts";

const cells: HabitLesson = [
  { role: "learner", text: "What is the difference between mitosis and meiosis?" },
  { role: "tutor", text: "**Mitosis** produces two identical daughter cells, whereas **meiosis** produces four genetically different gametes.\n\nMitosis happens in four stages:\n\n1. **Prophase** condenses the chromosomes.\n2. **Metaphase** lines the chromosomes up in the middle.\n3. **Anaphase** pulls the sister chromatids apart.\n4. **Telophase** forms two new nuclei.\n\nYour body uses mitosis for growth and repair, for example healing a cut. Meiosis makes sex cells, for example sperm and egg cells." },
  { role: "learner", text: "Why are the gametes different from each other?" },
  { role: "tutor", text: "Gametes differ because **crossing over** swaps DNA between paired chromosomes. Meiosis halves the chromosome number, so a fertilised egg ends up with a full set. An **allele** is one version of a gene. An **hour** is a long time for a cell. A common mistake is to think meiosis copies cells; it is not copying but reshuffling." },
];
const chain: HabitLesson = [
  { role: "learner", text: "Can you explain the chain rule? I keep getting derivatives of nested functions wrong." },
  { role: "tutor", text: "The **chain rule** tells you how to differentiate a *composition* of functions. If $y = f(g(x))$, then\n\n$$\\frac{dy}{dx} = f'(g(x)) \\cdot g'(x)$$\n\nThink of it as: differentiate the **outer function**, leave the inside alone, then multiply by the derivative of the **inner function**.\n\nA common mistake is to forget the inner derivative. For $\\sin(3x)$ the derivative is not $\\cos(3x)$ but $3\\cos(3x)$." },
  { role: "learner", text: "So for (x^2+1)^5 I would get 5(x^2+1)^4 times 2x?" },
  { role: "tutor", text: "Exactly right. The outer function is $u^5$, whose derivative is $5u^4$. The inner function is $u = x^2 + 1$, whose derivative is $2x$. Multiply them: $10x(x^2+1)^4$.\n\nA **composition** is just a function inside another function." },
];
const now = 1_800_000_000_000, day = 86_400_000;
const card = (id: string, front: string, back: string, dueAt: number, more = {}) => ({ id, front, back, srs: { ease: 2.5, intervalDays: 0, reps: 0, lapses: 0, dueAt, lastReviewedAt: 0, lastRating: null }, createdAt: now, updatedAt: now, ...more });
const imported = (noteGuid: string) => ({ anki: { noteGuid, noteId: 1, cardId: 1, deckId: 1 } });
const deck = {
  id: "d1", topic: "Spanish", slug: "greetings", title: "Greetings", createdAt: now, updatedAt: now,
  cards: [
    card("later", "adiós", "goodbye", now + day), card("due", "hola", "hello", now - 1000), card("overdue", " gracias ", "thank you", now - day), card("html", "<b>por favor</b>", "please", now - 5),
    card("long", "Explain the subjunctive", "x".repeat(200), now - 5), card("twin", "Hola", "good day, hello", now - 3 * day), card("ask", "How do you ask the time?", "¿Qué hora es?", now + 2 * day),
    card("dunder", "__init__", "the constructor", now - 9, imported("x9Q")), card("own", "**ser**", "to be, for good", now - 8, imported("keating-own")), card("plain", "mesa", "table", now - 7, imported("x9Q")), card("empty", "  ", "nothing", now - 7),
  ],
};
const publicFile = (path: string) => JSON.parse(readFileSync(resolve(import.meta.dir, "../../web/public", path), "utf8"));
const lessons: (GameContent | null)[] = [
  { ...arcade.fromChat(cells)!, id: "chat:cells" }, { ...arcade.fromChat(chain)!, id: "chat:chain" }, { ...arcade.fromDeck(deck as never, now)!, id: "deck:d1" },
  gameContentFromRepository({ kind: "github", owner: "karpathy", name: "micrograd", sha: "" } as never, publicFile("codebases/karpathy/micrograd/questions.json").questions.slice(0, 24)),
  gameContentFromPaper({ key: "abbott-2016", title: "Observation of Gravitational Waves" }, publicFile("papers/abbott-2016/questions.json").questions),
  // Too little for any game but one, and an item that turns every corner of a card.
  { id: "chat:thin", title: "One list", topic: "Tea", origin: "chat", items: [{ type: "sequence", id: "tea", skill: "ordering", prompt: "Making tea", steps: ["Boil water", "Warm the pot", "Add the leaves", "Pour", "Wait", "Strain", "Drink", "Wash up"] }] },
  { id: "chat:odd", title: "Odd ends", topic: "Ümläut & co.", origin: "chat", items: [
    { type: "choice", id: "article", skill: "recall", kind: "cloze", prompt: "Fill in: “It takes an ____ to boil an egg.”", answer: "**hour**", distractors: ["egg", "Minute", "$x$"] },
    { type: "choice", id: "opens", skill: "recall", kind: "cloze", prompt: "**____** is what plants breathe in.", answer: "Carbon dioxide", distractors: ["Oxygen", "nitrogen", "*Argon*"] },
    { type: "choice", id: "twice", skill: "recall", prompt: "____ and ____", answer: "this", distractors: ["that"] },
    { type: "choice", id: "code", skill: "recall", format: "code", prompt: "What does `f` give back?", answer: "a ``b`` c", distractors: ["`x`"] },
    { type: "claim", id: "swap", skill: "discrimination", truth: "Heat flows from the hot side to the cold side.", falsehoods: ["Heat flows from the cold side to the hot side."] },
    { type: "claim", id: "word", skill: "discrimination", truth: "A solvent dissolves the solute.", falsehoods: ["A solvent freezes the solute.", "A solvent heats the solute."] },
    { type: "fault", id: "lines", skill: "discrimination", lines: ["One", "Three", "Three"], wrong: 1, fix: "Two" },
    { type: "pair", id: "pair", skill: "recall", cue: "Osmosis", answer: "Water moving through a membrane towards the saltier side" },
    { type: "pair", id: "short", skill: "recall", cue: "Na", answer: "Sodium" }, { type: "pair", id: "short2", skill: "recall", cue: "K", answer: "Potassium" }, { type: "pair", id: "short3", skill: "recall", cue: "Fe", answer: "Iron" },
  ] },
];
writeFileSync(arcade.demosPath, arcade.writeDemos());
writeFileSync(arcade.lessonsPath, arcade.written(lessons.map((lesson) => lesson!)));

const all = ["demo:photosynthesis", "demo:chain-rule", "demo:binary-search", ...lessons.map((lesson) => lesson!.id)];
const plays: { call: string; args: unknown[] }[] = [];
const fits = Object.fromEntries(all.map((on) => [on, arcade.fits(on).map(({ ready }) => ready)]));
(["trace", "misprint", "bookmoth"] as const).forEach((call, game) => {
  all.filter((on) => fits[on]![game]).forEach((on, at) => {
    const seed = 1000 * (game + 1) + at;
    plays.push({ call, args: [{ on, seed, level: 2, timed: true, skill: 0.95, player: seed + 7 }] });
    plays.push({ call, args: [{ on, seed: seed + 50, level: at % 5 + 1, timed: at % 2 === 0, skill: 0.6, player: seed + 8, ...(at % 3 ? {} : { quits: 14 }) }] });
  });
  plays.push({ call, args: [{ on: all[0], seed: 0, level: 5, timed: true, skill: 1, player: 3 }] }, { call, args: [{ on: all[2], seed: 4_294_967_295, level: 1, timed: true, skill: 0.1, player: 4 }] });
});
const record = (right: number, missed: number) => ({ right, missed, at: now });
const situations = [
  { lesson: all[0], due: null, mastery: {}, memory: {}, now }, { lesson: null, due: null, mastery: {}, memory: {}, now }, { lesson: "chat:thin", due: ["deck:d1", 1], mastery: {}, memory: {}, now },
  { lesson: all[0], due: ["deck:d1", 6], mastery: {}, memory: {}, now }, { lesson: all[0], due: ["deck:d1", 6], mastery: {}, memory: { bookmoth: { best: 1, level: 1, plays: 1, at: now - 1000 } }, now }, { lesson: null, due: ["deck:d1", 1], mastery: {}, memory: {}, now },
  { lesson: all[0], due: null, mastery: { truefalse: record(1, 5), order: record(5, 0) }, memory: {}, now }, { lesson: all[0], due: null, mastery: { cloze: record(6, 0), apply: record(1, 3), order: record(9, 1), swap: record(8, 0) }, memory: {}, now },
  { lesson: "repository:karpathy/micrograd", due: null, mastery: { order: record(3, 0.2) }, memory: { misprint: { best: 1, level: 1, plays: 1, at: now - 1000 }, trace: { best: 1, level: 1, plays: 1, at: now - 4_000_000 } }, now },
  { lesson: "paper:abbott-2016", due: null, mastery: { order: record(3, 4), nonsense: record(9, 9) }, memory: {}, now }, { lesson: "chat:cells", due: null, mastery: { order: record(3, 0), truefalse: record(2, 0) }, memory: {}, now },
];
const summaries = plays.filter((_, at) => at % 2 === 1).map(({ call, args }) => [(arcade as never as Record<string, (play: arcade.Play) => { summary: { checks: { credit: number; picked: string | null }[] } }>)[call]!(args[0] as arcade.Play).summary, (args[0] as arcade.Play).on] as const);
const cases = [
  ...plays,
  ...all.flatMap((on) => ["prints", "cards", "fits"].map((call) => ({ call, args: [on] }))), { call: "fits", args: [null] }, { call: "catalog", args: [] }, { call: "fromDeck", args: [deck, now] }, { call: "fromDeck", args: [{ ...deck, cards: [] }, now] },
  ...[[0, 0, 5], [77, -1, 2], [4_294_967_295, 3, 9], [12, 100, 1]].map((args) => ({ call: "deals", args })),
  { call: "keys", args: [["The **Stroma**.", "  “So  it   goes…” ", "… and then `x;`", "ÉCOLE:", "a (b…)", "", "x\u00a0y,;"]] },
  ...[["The cat sat.", "The cat sat."], ["Heat flows from the cold side to the hot side.", "Heat flows from the hot side to the cold side."], ["A leaf breathes in oxygen, mostly.", "A leaf breathes in carbon dioxide, mostly."], ["$x^2$ is even", "$x^3$ is odd"], ["Plants make sugar", "Plants make sugar and oxygen"], ["The well-known **old** idea", "The well-known **new** idea"], ["", "All new"]].map((args) => ({ call: "marks", args })),
  { call: "labels", args: [[{}, { path: "src/a.ts" }, { path: "src/a.ts", lines: [3, 3] }, { path: "src/a.ts", lines: [3, 9] }, { page: 4, quote: "x" }, { quote: "  so it goes " }, { quote: "  " }]] },
  ...situations.map((situation) => ({ call: "recommends", args: [situation] })),
  ...summaries.map(([summary, on], at) => ({ call: "leaves", args: [summary, on, at % 2 ? "session-1" : null, ["d1:due", "d1:later"]] })),
];
writeFileSync(rulePath("arcade"), JSON.stringify({ about: "The games of the arcade, played by the same player in both languages, and what the arcade says and records about them.", module: "desktop/test/support/arcade.ts", cases }));
console.log(`${plays.length} sessions among ${cases.length} calls`);
