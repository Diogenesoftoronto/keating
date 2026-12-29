import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import {
  compileOpenUISourceToSharedDocument,
  readSourceCitations,
  sourceCitationLabel,
  sourceCitationUrl,
  validateSourceCitation,
  validateSourceCitations,
  validateUiDocument,
  type UiSourceCitation,
} from "../src/index.js";

const citation: UiSourceCitation = {
  path: "src/core/quiz.ts", startLine: 12, endLine: 18,
  repo: "octo-org/quiz.js", sha: "2efb5a1c0d", excerptHash: "fnv1a64:0123456789abcdef",
};

describe("source citations", () => {
  test("name lines of a file inside a repository", () => {
    expect(validateSourceCitation(citation)).toBe(true);
    expect(validateSourceCitation({ path: "README.md", startLine: 1, endLine: 1 })).toBe(true);
    const wrong: Record<string, unknown>[] = [
      { path: "" }, { path: "/etc/passwd" }, { path: "../secrets" }, { path: "src/../../x" }, { path: "src//x" }, { path: "src\\x" }, { path: "a\nb" }, { path: "x".repeat(1025) },
      { startLine: 0 }, { startLine: 1.5 }, { startLine: 19 }, { endLine: "18" }, { endLine: Number.MAX_SAFE_INTEGER + 1 },
      { repo: "quiz" }, { repo: "a/b/c" }, { repo: "octo/.." }, { repo: "https://github.com/a/b" },
      { sha: "main" }, { sha: "2EFB5A1C" }, { excerptHash: "" }, { excerptHash: "<b>" }, { url: "https://example.test" },
    ];
    for (const change of wrong) expect({ change, valid: validateSourceCitation({ ...citation, ...change }) }).toEqual({ change, valid: false });
    for (const value of [null, "src/a.ts:1", [citation]]) expect(validateSourceCitation(value)).toBe(false);
    expect(validateSourceCitations(Array.from({ length: 9 }, () => citation))).toBe(false);
  });

  test("read as an editor location and as a link to the pinned lines", () => {
    expect(sourceCitationLabel(citation)).toBe("src/core/quiz.ts:12-18");
    expect(sourceCitationLabel({ ...citation, endLine: 12 })).toBe("src/core/quiz.ts:12");
    expect(sourceCitationUrl(citation)).toBe("https://github.com/octo-org/quiz.js/blob/2efb5a1c0d/src/core/quiz.ts#L12-L18");
    expect(sourceCitationUrl({ path: "docs/a #1?.md", startLine: 3, endLine: 3, repo: "a/b" })).toBe("https://github.com/a/b/blob/HEAD/docs/a%20%231%3F.md#L3");
    expect(sourceCitationUrl({ path: "a.ts", startLine: 1, endLine: 1 })).toBeUndefined();
  });

  test("a link never leaves the cited repository, whatever the path holds", () => {
    fc.assert(fc.property(fc.string({ minLength: 1, maxLength: 40 }), (path) => {
      const candidate = { path, startLine: 1, endLine: 2, repo: "a/b" };
      if (!validateSourceCitation(candidate)) return;
      const url = new URL(sourceCitationUrl(candidate)!);
      expect(url.origin).toBe("https://github.com");
      expect(url.pathname.startsWith("/a/b/blob/HEAD/")).toBe(true);
      expect(url.search).toBe("");
      expect(url.hash).toBe("#L1-L2");
    }), { numRuns: 200 });
  });

  test("travel with a question, and a broken one does not cost the learner the question", () => {
    const question = JSON.stringify({
      question: "Which file grades an ordering question?", type: "multiple_choice", id: "grader", level: "recall",
      options: ["objective-quiz.ts", "ui.ts"], correctAnswer: "objective-quiz.ts", explanation: "It compares the whole sequence.",
      citations: [citation, { path: "../elsewhere", startLine: 1, endLine: 1 }, "src/a.ts:1"],
    });
    const document = compileOpenUISourceToSharedDocument(`root = LearningSurface([quiz])\nquiz = Quiz("q", "Grading", [${question}])`, { documentId: "cited", createdAt: "2026-08-10T00:00:00.000Z" });
    const node = document.nodes[0]!;
    if (node.type !== "quiz") throw new Error(`Unexpected ${node.type} node.`);
    expect(node.questions[0]!.citations).toEqual([citation]);
    const broken = structuredClone(document);
    (broken.nodes[0] as typeof node).questions[0]!.citations = [{ ...citation, path: "/etc/passwd" }];
    expect(validateUiDocument(broken)).toBe(false);
    expect(readSourceCitations(undefined)).toEqual([]);
    expect(readSourceCitations(Array.from({ length: 12 }, () => citation))).toHaveLength(8);
  });
});
