import { describe, expect, it } from "bun:test";
import { LANGUAGE_PRACTICE_ROUNDS_FIXTURE, type UiLanguagePracticeNode, type UiLanguageRound } from "@keating/learner-contracts";
import { checkLanguageAnswer, languageCompletion, languageMiss, languageReferenceAnswer } from "./game";

describe("language answer checks", () => {
  it("accepts harmless case, Unicode, whitespace and sentence punctuation without erasing accents", () => {
    const round = LANGUAGE_PRACTICE_ROUNDS_FIXTURE[0]!;
    expect(checkLanguageAnswer(round, "  ¡BUENOS  DI\u0301AS!  ")).toBe(true);
    expect(checkLanguageAnswer(round, "Buenos dias")).toBe(false);
    expect(checkLanguageAnswer(round, "Buenas noches")).toBe(false);
  });
  it("checks every token once in the authored order", () => {
    const round = LANGUAGE_PRACTICE_ROUNDS_FIXTURE[1]!;
    expect(checkLanguageAnswer(round, ["want", "a", "coffee"])).toBe(true);
    expect(checkLanguageAnswer(round, ["want", "coffee", "a"])).toBe(false);
    expect(checkLanguageAnswer(round, ["want", "a", "a"])).toBe(false);
    expect(checkLanguageAnswer(round, ["want"])).toBe(false);
  });
  it("accepts either copy of a word used twice, because the sentence reads the same", () => {
    const round: UiLanguageRound = { id: "table", kind: "word-order", prompt: "Build it", tokens: [{ id: "a", label: "la" }, { id: "b", label: "la" }, { id: "table", label: "mesa" }, { id: "and", label: "y" }, { id: "chair", label: "silla" }], correctOrder: ["a", "table", "and", "b", "chair"] };
    expect(checkLanguageAnswer(round, ["b", "table", "and", "a", "chair"])).toBe(true);
    expect(checkLanguageAnswer(round, ["b", "chair", "and", "a", "table"])).toBe(false);
  });
  it("never awards an objective pronunciation score", () => {
    expect(checkLanguageAnswer(LANGUAGE_PRACTICE_ROUNDS_FIXTURE[3]!, "Gracias")).toBe(false);
    const node: UiLanguagePracticeNode = { type: "language-practice", id: "language", title: "Spanish", language: "Spanish", rounds: LANGUAGE_PRACTICE_ROUNDS_FIXTURE };
    const result = languageCompletion(node, [{ roundId: "thanks", outcome: "practiced", attempts: 2, timeMs: 4_238 }], 7_901);
    expect(result).toMatchObject({ correct: 0, objectiveTotal: 3, pronunciationPracticed: 1, totalMs: 7_901 });
    expect(result.rounds[0]).toEqual({ roundId: "thanks", outcome: "practiced", attempts: 2, timeMs: 4_238 });
  });
});

describe("a missed answer read back", () => {
  const typed = (...acceptedAnswers: string[]): UiLanguageRound => ({ id: "typed", kind: "translation", prompt: "Say it", text: "", acceptedAnswers });
  const marks = (round: UiLanguageRound, answer: string | string[]) => languageMiss(round, answer).words.map(({ text, mark }) => mark === "right" ? text : `${text || "_"}:${mark}`).join(" ");
  const order = typed("Quisiera un café con leche, por favor");

  it("marks the kind of slip on the learner's own words", () => {
    expect(marks(order, "Quisiera un cafe con leche, por favor")).toBe("Quisiera un cafe:accent con leche, por favor");
    expect(marks(order, "quisiera un café con leche por favor.")).toBe("quisiera un café con leche:punctuation por favor");
    expect(marks(order, "Quisera un té con leche, por favor")).toBe("Quisera:close un té:wrong con leche, por favor");
    // "un" for "una" is another word, not a spelling slip.
    expect(marks(typed("una mesa"), "un mesa")).toBe("un:wrong mesa");
  });
  it("lines words up, so one missing or one too many does not spoil the rest", () => {
    expect(marks(order, "Quisiera café con leche, por favor")).toBe("Quisiera _:missing café con leche, por favor");
    expect(marks(order, "Quisiera un café con mucha leche, por favor")).toBe("Quisiera un café con mucha:extra leche, por favor");
    expect(marks(order, "un café con leche, por favor Quisiera")).toBe("un café con leche, por favor Quisiera:moved");
  });
  it("says what to look at without ever giving the right word away", () => {
    const answers = { "Quisiera un cafe con leche, por favor": "Every word is right. Check the accents.", "Quisiera un café con leche por favor": "Every word is right. Check the punctuation.", "Quisera un café con leche, por favor": "Nearly right. Check the spelling and the ending of the marked word.",
      "Quisiera un cafe con leche por favor": "Every word is right. Check the accents and punctuation.", "Quisiera un cafe leche por favor": "One word is missing. Then check the accents and punctuation of the dotted words.",
      "Quisiera un café leche, por favor": "One word is missing.", "Quisiera un café con leche, por favor señor": "One word too many.", "Quisiera un té con leche, por favor": "Look again at the marked word.", "Buenas noches": "This round expects different words." };
    for (const [answer, note] of Object.entries(answers)) {
      const miss = languageMiss(order, answer), written = answer.toLowerCase().split(" ");
      expect(miss.note).toBe(note);
      // Everything shown is something the learner wrote.
      for (const { text, mark } of miss.words) expect(mark === "missing" ? text === "" : written.includes(text.toLowerCase())).toBe(true);
    }
  });
  it("reads against the nearest accepted answer", () => {
    expect(marks(typed("Where is the bathroom", "Where is the toilet"), "Where is the toilett")).toBe("Where is the toilett:close");
  });
  it("keeps a nearly right sentence for the next try and clears one that is not", () => {
    expect(languageMiss(order, "Quisiera un cafe con leche, por favor").kept).toBe(7);
    expect(languageMiss(typed("Hola"), "Ola").kept).toBe(1);
    expect(languageMiss(LANGUAGE_PRACTICE_ROUNDS_FIXTURE[0]!, "Buenas noches").kept).toBe(0);
  });
  it("compares scripts written without spaces a character at a time", () => {
    const miss = languageMiss(typed("コーヒーが好きです。"), "コーヒーか好きです");
    expect(miss.joined).toBe(true);
    expect(miss.words.filter(({ mark }) => mark !== "right")).toEqual([{ text: "か", mark: "wrong" }, { text: "す", mark: "punctuation" }]);
    expect(miss.note).toBe("Look again at the marked character.");
    expect(languageMiss(typed("コーヒーが好きです。"), "コーヒーが好きです").note).toBe("Every character is right. Check the punctuation.");
  });
  it("keeps the run of a sentence already in order and judges nothing after the slip", () => {
    const round = LANGUAGE_PRACTICE_ROUNDS_FIXTURE[1]!;
    expect(languageReferenceAnswer(round)).toBe("Quiero un café");
    expect(languageMiss(round, ["want", "coffee", "a"])).toEqual({ words: [{ text: "Quiero", mark: "right" }, { text: "café", mark: "moved" }, { text: "un", mark: "later" }], note: "Right as far as “Quiero”. The next word is out of place.", kept: 1, joined: false });
    expect(languageMiss(round, ["a", "want", "coffee"])).toMatchObject({ note: "The sentence starts with another word.", kept: 0 });
  });
  it("lines up any pair of sentences without losing a word", () => {
    const words = ["uno", "dos", "tres", "cuatro", "cinco"];
    for (let seed = 1; seed < 300; seed++) {
      const pickSome = (step: number) => words.filter((_, index) => (seed * step + index * 7) % 5 < 3).sort((a, b) => (a.length * seed + a.charCodeAt(0)) % 7 - (b.length * seed + b.charCodeAt(0)) % 7);
      const [given, wanted] = [pickSome(3), pickSome(11)];
      if (!given.length || !wanted.length) continue;
      const miss = languageMiss(typed(wanted.join(" ")), given.join(" "));
      expect(miss.words.filter(({ mark }) => mark !== "missing").map(({ text }) => text)).toEqual(given);
      expect(miss.words.every(({ mark }) => mark === "right")).toBe(given.join(" ") === wanted.join(" "));
    }
  });
});
