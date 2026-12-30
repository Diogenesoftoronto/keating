import { Glob } from "bun";
import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { validateQuestionBank, type CodebaseQuestion } from "../../../shared/codebase/index";
import { shortHash } from "../../../shared/codebase/hash";
import {
  checkGameContent, gameItemsOf, gameSourceLabel, mergeGameContent, registerGameContentSource, registeredGameContent, type GameContent,
} from "../keating/arcade/content";
import { codeFaults, lineFaults } from "../keating/arcade/code-faults";
import { mothCards } from "../keating/arcade/bookmoth";
import { gameFit } from "../keating/arcade/catalog";
import { ARCADE_DEMOS } from "../keating/arcade/demo-content";
import { SKILL_BY_KIND, choiceFromQuestion, dueCardCount, gameContentFromDeck, gameContentFromLesson } from "../keating/arcade/lesson-content";
import { gameContentFromPaper } from "../keating/arcade/paper-content";
import { gameContentFromRepository } from "../keating/arcade/repository-content";
import type { FlashcardDeck } from "../keating/flashcard-types";
import type { HabitLesson } from "../keating/habits/lesson";
import { recessDollarsBalanced, recessPlainText, recessQuestionCandidates, withoutCitations } from "../keating/habits/recess-lesson";
import { initialSrsState } from "../keating/srs";
import { SHA, TEXTS } from "./fixtures/codebase";

const cells: HabitLesson = [
  { role: "learner", text: "What is the difference between mitosis and meiosis?" },
  { role: "tutor", text: "**Mitosis** produces two identical daughter cells, whereas **meiosis** produces four genetically different gametes.\n\nMitosis happens in four stages:\n\n1. **Prophase** condenses the chromosomes.\n2. **Metaphase** lines the chromosomes up in the middle.\n3. **Anaphase** pulls the sister chromatids apart.\n4. **Telophase** forms two new nuclei.\n\nYour body uses mitosis for growth and repair, for example healing a cut. Meiosis makes sex cells, for example sperm and egg cells." },
  { role: "learner", text: "Why are the gametes different from each other?" },
  { role: "tutor", text: "Gametes differ because **crossing over** swaps DNA between paired chromosomes. Meiosis halves the chromosome number, so a fertilised egg ends up with a full set. Prophase, metaphase and anaphase all happen in meiosis too, but twice. A common mistake is to think meiosis copies cells; it is not copying but reshuffling." },
];

const chainRule: HabitLesson = [
  { role: "learner", text: "Can you explain the chain rule? I keep getting derivatives of nested functions wrong." },
  { role: "tutor", text: "The **chain rule** tells you how to differentiate a *composition* of functions. If $y = f(g(x))$, then\n\n$$\\frac{dy}{dx} = f'(g(x)) \\cdot g'(x)$$\n\nThink of it as: differentiate the **outer function**, leave the inside alone, then multiply by the derivative of the **inner function**.\n\nA common mistake is to forget the inner derivative. For $\\sin(3x)$ the derivative is not $\\cos(3x)$ but $3\\cos(3x)$." },
  { role: "learner", text: "So for (x^2+1)^5 I would get 5(x^2+1)^4 times 2x?" },
  { role: "tutor", text: "Exactly right. The outer function is $u^5$, whose derivative is $5u^4$. The inner function is $u = x^2 + 1$, whose derivative is $2x$. Multiply them: $10x(x^2+1)^4$.\n\nA **composition** is just a function inside another function. You are applying the chain rule correctly now." },
];

const plain = (text: string) => recessPlainText(text).toLowerCase();

describe("game content from a chat", () => {
  test("a taught procedure arrives as one whole sequence, cited to the turn that taught it", () => {
    const content = gameContentFromLesson(cells)!;
    expect(content.origin).toBe("chat");
    expect(content.topic).toBe("Mitosis and meiosis");
    const [stages] = gameItemsOf(content, "sequence");
    expect(stages.steps.map(plain)).toEqual([
      "prophase condenses the chromosomes", "metaphase lines the chromosomes up in the middle",
      "anaphase pulls the sister chromatids apart", "telophase forms two new nuclei",
    ]);
    expect(stages.prompt).toBe("Mitosis happens in four stages");
    expect(stages.skill).toBe("ordering");
    expect(stages.source).toMatchObject({ turn: 1 });
    expect(recessPlainText(cells[1].text)).toContain(stages.source!.quote!);
  });

  test("a lesson beside a paper plays without its page numbers, and an abbreviation ends no sentence", () => {
    const content = gameContentFromLesson([
      { role: "learner", text: "How did they rule out that the signal was just noise?" },
      { role: "tutor", text: "They compared the signal with **background** made on purpose [p. 5]. The search goes like this:\n\n1. Two detectors record the same shape [p. 2].\n2. One record is shifted in time against the other [pp. 5-6].\n3. Chance matches in the shifted data are counted [p. 6].\n\nThe **false alarm rate** is how often noise alone would look this strong, i.e. how lucky the noise would have to be [p. 6]. A **matched filter** compares the data with predicted waveforms [p. 5], e.g. those of Fig. 2. The code is in `find[0]` [src/search.ts:12-18]." },
    ])!;
    const [search] = gameItemsOf(content, "sequence");
    expect(search.steps).toEqual(["Two detectors record the same shape", "One record is shifted in time against the other", "Chance matches in the shifted data are counted"]);
    const said = JSON.stringify(content.items);
    expect(said).not.toMatch(/\[?pp?\.|\.ts|\]\./);
    expect(gameItemsOf(content, "claim").every(({ truth }) => !/(?:i\.e|e\.g|Fig)\.$/.test(truth))).toBe(true);
    expect(withoutCitations("Take `row[0]` or [1, 2, 3], not xs[2].[3] See [the page](x) [12].")).toBe("Take `row[0]` or [1, 2, 3], not xs[2]. See [the page](x).");
    // A list with one number in it can be the very thing that was taught.
    for (const taught of ["Popping twice returns [5].", "After the last pass the list is [7]", "$$\\det A = 3 [2]$$", "xs = [4]."]) expect(withoutCitations(taught)).toBe(taught);
  });

  test("a sentence with nothing left in it but the blank is not a question", () => {
    const cues = gameItemsOf(gameContentFromLesson([
      { role: "learner", text: "How do they know it was black holes?" },
      { role: "tutor", text: "From the **frequency**. The **frequency** swept from 35 Hz to 250 Hz. The **chirp mass** sets how fast the frequency rises. A **black hole** is a place that light cannot leave." },
    ])!, "choice").map(choice => choice.prompt);
    expect(cues).not.toBeEmpty();
    expect(cues.filter(cue => /From the ____/.test(cue))).toEqual([]);
  });

  test("a lesson with no list still offers the order a sentence states", () => {
    const [told] = gameItemsOf(gameContentFromLesson(chainRule)!, "sequence");
    expect(told.steps.map(plain)).toEqual([
      "differentiate the outer function", "leave the inside alone", "multiply by the derivative of the inner function",
    ]);
    expect(told.prompt).toBe("Think of it as");
  });

  test("dated events become a timeline without their dates", () => {
    const [events] = gameItemsOf(gameContentFromLesson([
      { role: "learner", text: "Walk me through the French Revolution" },
      { role: "tutor", text: "The **monarchy** was bankrupt. In 1792, France became a republic. In May 1789, the Estates-General met at Versailles. In July 1789 a Paris crowd stormed the Bastille. In 1799 Napoleon seized power in a coup." },
    ])!, "sequence");
    expect(events.prompt).toBe("In the order they happened");
    expect(events.steps).toEqual([
      "The Estates-General met at Versailles", "A Paris crowd stormed the Bastille", "France became a republic", "Napoleon seized power in a coup",
    ]);
  });

  test("claims keep the tutor's sentence and change one idea in each false version", () => {
    const content = gameContentFromLesson(cells)!;
    const claims = gameItemsOf(content, "claim");
    expect(claims.length).toBeGreaterThanOrEqual(4);
    for (const claim of claims) {
      expect(recessPlainText(cells.filter(turn => turn.role === "tutor").map(turn => turn.text).join(" "))).toContain(recessPlainText(claim.truth));
      expect(claim.falsehoods.length).toBeGreaterThanOrEqual(1);
      expect(claim.falsehoods.length).toBeLessThanOrEqual(3);
      for (const lie of claim.falsehoods) {
        expect(plain(lie)).not.toBe(plain(claim.truth));
        expect(recessDollarsBalanced(lie)).toBe(true);
        // One idea changed: the lie is about as long as the truth, never a different sentence.
        expect(Math.abs(lie.length - claim.truth.length)).toBeLessThan(24);
      }
      expect(claim.source).toBeDefined();
    }
    // The two sides the lesson set against each other change places: the most believable corruptions.
    const contrast = claims.find(claim => claim.truth.startsWith("**Mitosis** produces"))!;
    expect(contrast.falsehoods.slice(0, 2)).toEqual([
      "**Mitosis** produces two different daughter cells, whereas **meiosis** produces four genetically identical gametes.",
      "**Meiosis** produces two identical daughter cells, whereas **mitosis** produces four genetically different gametes.",
    ]);
    // What one listed stage does is said of another.
    expect(claims.find(claim => claim.truth.startsWith("**Metaphase** lines"))!.falsehoods).toContain("**Anaphase** lines the chromosomes up in the middle.");
  });

  test("code in the lesson yields lines changed the way real bugs change them", () => {
    const code = "async function loadUser(id) {\n  const response = await fetch(`/users/${id}`);\n  if (!response.ok) {\n    throw new Error(\"not > found\");\n  }\n  return response.json();\n}";
    const content = gameContentFromLesson([
      { role: "learner", text: "How do I fetch in JavaScript?" },
      { role: "tutor", text: `An **async function** always returns a **promise**.\n\n\`\`\`js\n${code}\n\`\`\`` },
    ])!;
    const faults = gameItemsOf(content, "fault");
    expect(faults.map(fault => [fault.wrong, fault.lines[fault.wrong].trim()])).toEqual([
      [1, "const response = fetch(`/users/${id}`);"], [2, "if (response.ok) {"], [5, "response.json();"],
    ]);
    for (const fault of faults) {
      expect(fault).toMatchObject({ format: "code", prompt: "`loadUser`, from the lesson", source: { turn: 1 } });
      expect(fault.lines.with(fault.wrong, fault.fix).join("\n")).toBe(code);
    }
    // A long listing is cut around the line, which is not always in the middle of the cut.
    const long = Array.from({ length: 30 }, (_, at) => `  if (total === ${at + 10}) return ${at + 10};`).join("\n");
    const places = [long, `${long}\n`, `${long} `, `${long}\n\n`].flatMap(text => codeFaults(text)).map(fault => {
      expect(fault.lines).toHaveLength(9);
      return fault.wrong;
    });
    expect(new Set(places).size).toBeGreaterThan(2);
    // Two lines is a snippet, not a listing to search.
    expect(codeFaults("let low = 0;\nlow += 1;")).toEqual([]);
    // Nothing inside a string or a comment is a bug.
    expect(lineFaults('print("a < b and c")  # x == 1')).toEqual([]);
  });

  test("a vocabulary lesson yields pairs, and statements that match a word with the wrong meaning", () => {
    const content = gameContentFromLesson([
      { role: "learner", text: "Teach me some Spanish greetings" },
      { role: "tutor", text: "Here are the essentials:\n\n- *hola* — hello\n- *adiós* — goodbye\n- *gracias* — thank you" },
    ])!;
    expect(gameItemsOf(content, "pair").map(pair => [pair.cue, pair.answer])).toEqual([["*hola*", "hello"], ["*adiós*", "goodbye"], ["*gracias*", "thank you"]]);
    const [hola] = gameItemsOf(content, "claim");
    expect(hola).toMatchObject({ truth: "*hola*: hello", falsehoods: ["*hola*: goodbye", "*hola*: thank you"] });
  });

  test("praise and pointers are never offered as claims about the subject", () => {
    const truths = gameItemsOf(gameContentFromLesson(chainRule)!, "claim").map(claim => claim.truth);
    expect(truths.some(truth => /^You are applying/.test(truth))).toBe(false);
    expect(truths.some(truth => /^Multiply them/.test(truth))).toBe(false);
    expect(truths).toContain("The outer function is $u^5$, whose derivative is $5u^4$.");
  });

  test("every Recess question becomes a choice with its kind's skill, except pictures and true-or-false", () => {
    const content = gameContentFromLesson(cells)!;
    const choices = gameItemsOf(content, "choice");
    const candidates = recessQuestionCandidates(cells).filter(question => question.kind !== "truefalse");
    expect(choices.map(choice => choice.id)).toEqual(candidates.map(question => question.id));
    for (const choice of choices) {
      const question = candidates.find(item => item.id === choice.id)!;
      expect([choice.answer, ...choice.distractors]).toEqual([...question.a]);
      expect(choice.skill).toBe(SKILL_BY_KIND[question.kind]);
    }
    expect(new Set(choices.map(choice => choice.skill))).toEqual(new Set(["recall", "ordering", "discrimination", "transfer"]));
    expect(choiceFromQuestion({ q: "True or false: x", kind: "truefalse", a: ["True", "False"] })).toBeNull();
    expect(choiceFromQuestion({ q: "What colour is it?", a: ["Blue", "Red"], image: { id: "i", alt: "", src: "data:," } })).toBeNull();
  });

  test("the same chat always yields the same content, and extra questions join it once", () => {
    const first = gameContentFromLesson(cells)!, again = gameContentFromLesson(cells)!;
    expect(again).toEqual(first);
    const extra = { q: "Which phase comes last in mitosis?", a: ["Telophase", "Prophase", "Anaphase"], kind: "order" as const, id: "model_1" };
    const more = gameContentFromLesson(cells, { questions: [extra, extra] })!;
    expect(more.items.length).toBe(first.items.length + 1);
    expect(more.id).not.toBe(first.id);
    expect(new Set(more.items.map(item => item.id)).size).toBe(more.items.length);
  });

  test("a chat that has taught nothing yet has no content", () => {
    expect(gameContentFromLesson([])).toBeNull();
    expect(gameContentFromLesson([{ role: "learner", text: "hello" }])).toBeNull();
  });
});

describe("game content from a deck", () => {
  const now = 1_800_000_000_000;
  const card = (id: string, front: string, back: string, dueAt: number) => ({ id, front, back, srs: { ...initialSrsState(now), dueAt }, createdAt: now, updatedAt: now });
  const deck: FlashcardDeck = {
    id: "d1", topic: "Spanish", slug: "greetings", title: "Greetings", createdAt: now, updatedAt: now,
    cards: [
      card("later", "adiós", "goodbye", now + 86_400_000),
      card("due", "hola", "hello", now - 1000),
      card("overdue", "gracias", "thank you", now - 86_400_000),
      card("html", "<b>por favor</b>", "please", now - 5),
      card("long", "Explain the subjunctive", "x".repeat(200), now - 5),
    ],
  };

  test("due cards come first, soonest due first, and cards a playing card cannot hold stay in the deck", () => {
    const content = gameContentFromDeck(deck, now)!;
    expect(content).toMatchObject({ id: "deck:d1", origin: "deck", topic: "Spanish", title: "Greetings" });
    expect(gameItemsOf(content, "pair").map(pair => [pair.cue, pair.answer])).toEqual([["gracias", "thank you"], ["hola", "hello"], ["adiós", "goodbye"]]);
    expect(dueCardCount([deck], now)).toBe(4);
    // A board shows Markdown, and an imported card was never written in it.
    const python = [card("dunder", "__init__", "the constructor", now), card("kwargs", "**kwargs", "named arguments", now), card("def", "def", "starts a function", now)];
    const cues = (noteGuid?: string) => gameItemsOf(gameContentFromDeck({ ...deck, cards: python.map(card => ({ ...card, ...(noteGuid ? { anki: { noteGuid, noteId: 1, cardId: 1, deckId: 1 } } : {}) })) }, now)!, "pair").map(pair => pair.cue);
    expect(cues("x9Q")).toEqual(["def"]);
    expect(cues("keating-dunder")).toEqual(cues());
    expect(cues()).toHaveLength(3);
    expect(gameContentFromDeck({ ...deck, cards: [] }, now)).toBeNull();
    // Every card also reads as a printed line, right or matched with another card's answer.
    expect(gameItemsOf(content, "claim").map(claim => [claim.truth, claim.falsehoods])).toEqual([
      ["gracias: thank you", ["gracias: goodbye", "gracias: hello"]], ["hola: hello", ["hola: goodbye", "hola: thank you"]],
      ["adiós: goodbye", ["adiós: thank you", "adiós: hello"]],
    ]);
  });
});

describe("game content from a repository", () => {
  const repo = { owner: "acme", name: "serve", sha: SHA };
  const named = { ...repo, kind: "github" as const };
  function ask(id: string, kind: CodebaseQuestion["kind"], path: string, [startLine, endLine]: [number, number], question: Partial<CodebaseQuestion["question"]>, rest: Partial<CodebaseQuestion> = {}): CodebaseQuestion {
    const excerpt = TEXTS[path].split("\n").slice(startLine - 1, endLine).join("\n");
    return {
      id, kind, difficulty: "medium", module: "src", stopId: null, citations: [{ path, startLine, endLine, sha: SHA, excerptHash: shortHash(excerpt) }],
      question: { id, level: "recall", kind: "multiple_choice", prompt: "", explanation: "", ...question } as CodebaseQuestion["question"], ...rest,
    };
  }
  const main = TEXTS["src/cli.ts"].split("\n").slice(4, 8), changed = main.with(1, main[1].replace("??", "||"));
  const questions = [
    ask("calls", "trace", "src/cli.ts", [5, 8], { kind: "ordering", prompt: "Put the calls in the order they run", items: ["`parse`", "`main`", "`loadConfig`"], correctAnswers: ["`main`", "`loadConfig`", "`parse`"] }),
    ask("imports", "structure", "src/cli.ts", [1, 2], { kind: "ordering", prompt: "Follow the imports from the command", items: ["`load.ts`", "`cli.ts`", "`node:fs`"], correctAnswers: ["`cli.ts`", "`load.ts`", "`node:fs`"] }),
    ask("where", "locate", "src/config/load.ts", [6, 6], { prompt: "Which file defines `loadConfig`?", choices: [{ id: "a", label: "`src/cli.ts`" }, { id: "b", label: "`src/config/load.ts`" }, { id: "c", label: "`src/server.ts`" }], correctAnswer: "b" }),
    ask("fields", "structure", "src/cli.ts", [1, 8], { kind: "matching", prompt: "Match each file to what it does.", items: ["`cli.ts`", "`server.ts`"], choices: [{ id: "x", label: "Runs the command" }, { id: "y", label: "Opens the port" }], correctMatches: ["x", "y"], correctAnswer: "`cli.ts`:x; `server.ts`:y" },
      { citations: ["src/cli.ts", "src/server.ts"].map(path => ask("", "structure", path, [1, 1], {}).citations[0]) }),
    ask("bug", "bug-hunt", "src/cli.ts", [5, 8], { prompt: "One line was changed. Which?", choices: [5, 6, 7].map(line => ({ id: `L${line}`, label: `Line ${line}` })), correctAnswer: "L6" },
      { code: { path: "src/cli.ts", startLine: 5, language: "typescript", text: changed.join("\n") }, mutation: { operator: "wrong-constant", line: 6, original: main[1], mutated: changed[1] } }),
    ask("shown", "read", "src/cli.ts", [6, 6], { prompt: "What does `argv` refer to here?", choices: [{ id: "a", label: "The parameter" }, { id: "b", label: "A global" }], correctAnswer: "a" }, { code: { path: "src/cli.ts", startLine: 5, language: "typescript", text: main.join("\n") } }),
    ask("several", "structure", "src/cli.ts", [1, 2], { kind: "multi_select", prompt: "Which files does `cli.ts` import?", choices: [{ id: "a", label: "`load.ts`" }, { id: "b", label: "`server.ts`" }, { id: "c", label: "`node:fs`" }], correctAnswers: ["a", "b"] }),
  ];

  test("paths become sequences, changed lines faults and definitions choices, each citing its lines", () => {
    expect(validateQuestionBank({ schemaVersion: 1, repo, seed: "test", questions })).toBe(true);
    const content = gameContentFromRepository(named, questions)!;
    expect(content).toMatchObject({ title: "acme/serve", topic: "acme/serve", origin: "repository" });
    // What needs its code beside it, or has several right answers, stays with the practice questions.
    expect(content.items.map(item => [item.id, item.type, item.skill])).toEqual([
      ["repo_calls", "sequence", "ordering"], ["repo_imports", "sequence", "ordering"], ["repo_where", "choice", "recall"],
      ["repo_fields_0", "choice", "recall"], ["repo_fields_1", "choice", "recall"], ["repo_bug", "fault", "discrimination"],
    ]);
    expect(gameItemsOf(content, "sequence")[0]).toMatchObject({ steps: ["`main`", "`loadConfig`", "`parse`"], source: { path: "src/cli.ts", lines: [5, 8] } });
    const [where, , opens] = gameItemsOf(content, "choice");
    expect(where).toMatchObject({ answer: "`src/config/load.ts`", distractors: ["`src/cli.ts`", "`src/server.ts`"], source: { path: "src/config/load.ts", lines: [6, 6] } });
    // Each pair is settled in its own file.
    expect(opens).toMatchObject({ prompt: "Match each file to what it does: `server.ts`", answer: "Opens the port", distractors: ["Runs the command"], source: { path: "src/server.ts" } });
    const [bug] = gameItemsOf(content, "fault");
    expect([bug.firstLine! + bug.wrong, bug.lines[bug.wrong], bug.fix]).toEqual([6, changed[1].replace("\t", "  "), main[1].replace("\t", "  ")]);
  });

  test("a repository without an owner is named by itself, and one with nothing to play has no content", () => {
    expect(gameContentFromRepository({ ...named, kind: "local", owner: null }, questions)).toMatchObject({ title: "serve", topic: "local/serve" });
    // Radicle has no owners, and a repository there is not a folder of the learner's own.
    expect(gameContentFromRepository({ ...named, kind: "radicle", owner: null }, questions)).toMatchObject({ title: "serve", topic: "radicle/serve" });
    expect(gameContentFromRepository(named, questions.filter(question => question.id === "shown"))).toBeNull();
    // One that names its line in words can be asked without showing it.
    const named6 = ask("told", "read", "src/cli.ts", [6, 6], { prompt: "`main` checks `argv.length` on line 6 of `src/cli.ts`. What happens when that is true?", choices: [{ id: "a", label: "It returns `null`." }, { id: "b", label: "It throws an error." }], correctAnswer: "a" }, { code: { path: "src/cli.ts", startLine: 5, language: "typescript", text: `${main[0]}\n  if (argv.length) ______` } });
    expect(gameContentFromRepository(named, [named6])!.items).toMatchObject([{ id: "repo_told", type: "choice", answer: "It returns `null`.", distractors: ["It throws an error."] }]);
  });
});

describe("the arcade on a paper", () => {
  const papers = resolve(import.meta.dir, "../../public/papers");
  const played = async (paper: string) => gameContentFromPaper({ key: paper, title: `About ${paper}` }, (await Bun.file(resolve(papers, paper, "questions.json")).json()).questions)!;

  test("its argument becomes a sequence, its claims choices and its limits statements, each with its reason", async () => {
    const content = await played("abbott-2016");
    expect(content).toMatchObject({ id: "paper:abbott-2016", topic: "About abbott-2016", origin: "paper" });
    // A guess made before reading is no answer to get wrong.
    expect(content.items.find(item => item.id === "paper_guess")).toBeUndefined();
    const [argument] = gameItemsOf(content, "sequence");
    expect(argument.stepSources![0]).toMatchObject({ page: 2, quote: expect.stringContaining("September 14, 2015") });
    const claim = gameItemsOf(content, "choice").find(item => item.id === "paper_evidence_0")!;
    expect(claim).toMatchObject({
      prompt: "“The two objects were far more compact than ordinary stars.” Which is the evidence the paper gives for it?",
      answer: "They reached 75 orbits a second without touching", source: { page: 3 }, why: expect.stringContaining("a different doubt"),
    });
    expect(gameSourceLabel(claim.source)).toBe("p. 3");
    expect(gameItemsOf(content, "claim").at(-1)).toMatchObject({
      truth: "This observation shows it: Black holes heavier than about 25 Suns exist", falsehoods: ["It would take more to know: Black holes heavier than about 25 Suns exist"],
    });
    // No passage is plainly about this statement, so no page is named rather than a wrong one.
    expect(gameItemsOf(content, "claim").at(-1)!.source).toBeUndefined();
    // Sorting statements is work for Misprint. The moth does not eat the same few words out of each.
    expect(mothCards(content).filter(card => card.answer === "This observation shows it")).toEqual([]);
  });

  test("every paper with questions can be played in all three games", async () => {
    const unplayable: string[] = [];
    for (const file of new Glob("*/questions.json").scanSync(papers)) {
      const paper = file.split("/")[0], content = await played(paper);
      for (const game of ["trace", "misprint", "bookmoth"] as const) if (!gameFit(game, content).ready) unplayable.push(`${paper}: ${game}`);
    }
    expect(unplayable).toEqual([]);
  });
});

describe("the content contract", () => {
  test("the authored demos are valid as written, and each feeds every game", () => {
    for (const demo of ARCADE_DEMOS) {
      expect(checkGameContent(demo)).toEqual(demo);
      for (const type of ["sequence", "claim", "choice", "pair"] as const) expect(gameItemsOf(demo, type).length).toBeGreaterThanOrEqual(3);
      for (const item of demo.items) for (const text of Object.values(item).filter((value): value is string => typeof value === "string")) {
        expect(recessDollarsBalanced(text)).toBe(true);
      }
    }
    const repository = ARCADE_DEMOS.find(demo => demo.id === "demo:binary-search")!;
    const faults = gameItemsOf(repository, "fault");
    expect(faults.length).toBeGreaterThanOrEqual(3);
    for (const fault of faults) {
      expect(fault.source?.path).toBe("src/search/binary-search.ts");
      expect(fault.lines.length).toBe(fault.source!.lines![1] - fault.source!.lines![0] + 1);
      expect(fault.lines[fault.wrong]).not.toBe(fault.fix);
    }
  });

  test("items from outside are checked: malformed, ambiguous and repeated ones are dropped, never repaired", () => {
    const content = checkGameContent({
      id: "repo:1", title: "Auth flow", topic: "Auth", origin: "repository",
      items: [
        { type: "sequence", id: "s1", skill: "ordering", prompt: "Login", steps: ["a", "b", "c"], decoys: ["b", "z"], stepSources: [{ path: "a.ts", lines: [1, 2] }, null, { path: "c.ts", lines: [9, 3] }] },
        { type: "sequence", id: "s2", skill: "ordering", prompt: "Too short", steps: ["a", "b"] },
        { type: "sequence", id: "s3", skill: "ordering", prompt: "Repeats", steps: ["a", "A ", "c"] },
        { type: "fault", id: "f1", skill: "discrimination", format: "code", lines: ["x = 1", "y = 3"], wrong: 1, fix: "y = 2", firstLine: 10, source: { path: "m.ts", lines: [10, 11], turn: -1 } },
        { type: "fault", id: "f2", skill: "discrimination", lines: ["x = 1", "y = 2"], wrong: 5, fix: "y = 3" },
        { type: "fault", id: "f3", skill: "discrimination", lines: ["x = 1", "y = 2"], wrong: 1, fix: "y = 2" },
        { type: "choice", id: "c1", skill: "recall", prompt: "Q", answer: "A", distractors: ["B", "a"] },
        { type: "choice", id: "c2", skill: "recall", prompt: "Q", answer: "A", distractors: ["B"], kind: "name" },
        { type: "choice", id: "c2", skill: "recall", prompt: "Again", answer: "A", distractors: ["B"] },
        { type: "claim", id: "k1", skill: "sorcery", truth: "T", falsehoods: ["F"] },
        { type: "pair", id: "p1", skill: "recall", cue: "cue", answer: "" },
        { type: "riddle", id: "r1", skill: "recall" },
        null,
      ],
    })!;
    expect(content.items.map(item => item.id)).toEqual(["s1", "f1", "c2"]);
    const [sequence] = gameItemsOf(content, "sequence");
    // A decoy that is really a step is removed; a backwards line range is not a source.
    expect(sequence.decoys).toEqual(["z"]);
    expect(sequence.stepSources).toEqual([{ path: "a.ts", lines: [1, 2] }, undefined, { path: "c.ts" }]);
    expect(gameItemsOf(content, "fault")[0]).toMatchObject({ format: "code", firstLine: 10, source: { path: "m.ts", lines: [10, 11] } });
    expect(gameItemsOf(content, "fault")[0].source).not.toHaveProperty("turn");
    expect(gameItemsOf(content, "choice")[0].prompt).toBe("Q");
    expect(checkGameContent({ id: "x", title: "t", topic: "t", origin: "repository", items: [] })).toBeNull();
    expect(checkGameContent({ id: "x", title: "t", topic: "t", origin: "elsewhere", items: content.items })).toBeNull();
    expect(checkGameContent(null)).toBeNull();
  });

  test("a long listing from a file is cut around its wrong line, which keeps its number in that file", () => {
    const file = Array.from({ length: 40 }, (_, at) => at % 5 === 4 ? "" : `\t\tstep${at + 100}(count);`);
    const cut = (wrong: number, id = `bug${wrong}`) => {
      const lines = file.with(wrong, "\t\tif (count > limit) return;");
      const content = checkGameContent({ id: "repo:1", title: "Limits", topic: "Limits", origin: "repository", items: [
        { type: "fault", id, skill: "discrimination", format: "code", lines, wrong, fix: "\t\tif (count >= limit) return;", decoys: ["\t\tif (count < limit) return;"], firstLine: 100, source: { path: "src/limits.ts", lines: [100, 139] } },
      ] });
      return gameItemsOf(content!, "fault")[0];
    };
    const places = [0, 3, 12, 20, 27, 31, 39].map(wrong => {
      const fault = cut(wrong);
      expect(fault.lines).toHaveLength(9);
      expect(fault.lines[fault.wrong]).toBe("if (count > limit) return;");
      expect([fault.fix, fault.decoys]).toEqual(["if (count >= limit) return;", ["if (count < limit) return;"]]);
      // Line 100 of the file is the first of the listing, so the wrong line is still where the file has it.
      expect(fault.firstLine! + fault.wrong).toBe(100 + wrong);
      for (const [at, line] of fault.lines.entries()) if (at !== fault.wrong) expect(line).toBe(file[fault.firstLine! - 100 + at].trim());
      return fault.wrong;
    });
    expect(new Set(places).size).toBeGreaterThan(3);
    expect(cut(20)).toEqual(cut(20));
    // Dense code would run off a phone, so fewer of its lines are shown, and never too few to search.
    for (const width of [70, 110, 300]) {
      const dense = Array.from({ length: 12 }, (_, at) => `check(${at});`.padEnd(width, "x"));
      const { lines, wrong, firstLine } = gameItemsOf(checkGameContent({ id: "x", title: "t", topic: "t", origin: "repository", items: [
        { type: "fault", id: `dense${width}`, skill: "discrimination", format: "code", lines: dense, wrong: 6, fix: "check(6);", firstLine: 1 },
      ] })!, "fault")[0];
      expect(lines).toHaveLength(width === 70 ? 6 : 5);
      expect([lines[wrong], firstLine! + wrong]).toEqual([dense[6], 7]);
    }
    // Indentation that carries the shape of the code stays; only what every line shares goes.
    const nested = checkGameContent({ id: "x", title: "t", topic: "t", origin: "repository", items: [
      { type: "fault", id: "n", skill: "discrimination", format: "code", lines: ["\tfor (;;) {", "\t\tcount--;", "\t}"], wrong: 1, fix: "\t\tcount++;" },
    ] })!;
    expect(gameItemsOf(nested, "fault")[0]).toMatchObject({ lines: ["for (;;) {", "  count--;", "}"], fix: "  count++;" });
  });

  test("a source reads as a file and its lines, or as the quoted words", () => {
    expect(gameSourceLabel({ path: "src/a.ts", lines: [12, 18] })).toBe("src/a.ts:12–18");
    expect(gameSourceLabel({ path: "src/a.ts", lines: [7, 7] })).toBe("src/a.ts:7");
    expect(gameSourceLabel({ path: "src/a.ts" })).toBe("src/a.ts");
    expect(gameSourceLabel({ turn: 1, quote: "Prophase condenses the chromosomes." })).toBe("Prophase condenses the chromosomes.");
    expect(gameSourceLabel(undefined)).toBeNull();
  });

  test("another feature's lesson joins a chat's own content through a registered source", () => {
    const repository: GameContent = { ...ARCADE_DEMOS[2], id: "repo:demo", origin: "repository" };
    const calls: (string | undefined)[] = [];
    const remove = registerGameContentSource(context => { calls.push(context.sessionId); return context.sessionId === "s1" ? repository : null; });
    const broken = registerGameContentSource(() => { throw new Error("offline"); });
    try {
      expect(registeredGameContent({ sessionId: "s2", lesson: [] })).toEqual([]);
      const [found] = registeredGameContent({ sessionId: "s1", lesson: [] });
      expect(found.id).toBe("repo:demo");
      const chat = gameContentFromLesson(cells)!;
      const merged = mergeGameContent(chat, found, found);
      expect(merged).toMatchObject({ id: chat.id, origin: "chat", title: chat.title });
      expect(merged.items.length).toBe(chat.items.length + repository.items.length);
      expect(calls).toEqual(["s2", "s1"]);
    } finally {
      remove();
      broken();
    }
    expect(registeredGameContent({ sessionId: "s1", lesson: [] })).toEqual([]);
  });
});
