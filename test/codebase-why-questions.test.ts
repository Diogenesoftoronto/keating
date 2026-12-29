import { describe, expect, test } from "bun:test";
import { validateQuestionBank, type CodebaseQuestion, type QuestionBank } from "../shared/codebase/index.js";

const SHA = "a".repeat(40);
const CITED = { path: "src/load.ts", startLine: 1, endLine: 3, sha: SHA, excerptHash: "0".repeat(16) };
const bankOf = (question: Partial<CodebaseQuestion>): QuestionBank => ({
  schemaVersion: 1, repo: { owner: "acme", name: "serve", sha: SHA }, seed: "s",
  questions: [{
    id: "why-1", kind: "why", difficulty: "medium", stopId: null, module: "src", citations: [],
    question: { id: "why-1", kind: "multiple_choice", level: "analysis", prompt: "What problem led to `load`?", choices: [{ id: "a", label: "Slow starts" }, { id: "b", label: "Lost settings" }], correctAnswer: "a", explanation: "Starting took ten seconds." },
    quotes: [{ text: "Starting takes ten seconds\non a cold disk.", title: "Slow start", url: "https://github.com/acme/serve/issues/12", date: "2026-01-02T03:04:05Z" }],
    ...question,
  } as CodebaseQuestion],
});

describe("questions about why", () => {
  test("rest on what someone wrote instead of on lines of code", () => {
    expect(validateQuestionBank(bankOf({}))).toBe(true);
    expect(validateQuestionBank(bankOf({ citations: [CITED] }))).toBe(true);
    expect(validateQuestionBank(bankOf({ quotes: undefined }))).toBe(false);
    expect(validateQuestionBank(bankOf({ quotes: [] }))).toBe(false);
    expect(validateQuestionBank(bankOf({ quotes: [{ text: "  \n", title: "Slow start", url: null, date: null }] }))).toBe(false);
  });

  test("leave every other kind with lines that settle it", () => {
    const { quotes: _quotes, ...located } = bankOf({ kind: "locate", citations: [CITED] }).questions[0]!;
    expect(validateQuestionBank({ ...bankOf({}), questions: [located] })).toBe(true);
    expect(validateQuestionBank({ ...bankOf({}), questions: [{ ...located, citations: [] }] })).toBe(false);
    expect(validateQuestionBank(bankOf({ kind: "locate", citations: [CITED] }))).toBe(false);
  });

  test("never link to anything but a plain web page", () => {
    const linked = (url: string) => validateQuestionBank(bankOf({ quotes: [{ text: "Slow", title: "Slow start", url, date: null }] }));
    expect(linked("https://github.com/acme/serve/issues/12#issuecomment-3")).toBe(true);
    for (const url of ["javascript:alert(1)", "http://github.com/acme", "https://user:pass@github.com/", "https://", "//github.com", "https://a b", "data:text/html,x"]) expect(linked(url)).toBe(false);
  });
});
