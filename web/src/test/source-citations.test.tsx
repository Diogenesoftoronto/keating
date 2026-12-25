import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { compileOpenUISourceToSharedDocument } from "../../../packages/learner-contracts/src/index";
import { OpenSourceContext } from "../components/lesson/SourceCitations";
import { Question, SharedUiDocumentRenderer } from "../keating/openui/shared-renderer";

const document = compileOpenUISourceToSharedDocument(`root = LearningSurface([quiz], "", "", "resumable")
quiz = Quiz("grading", "Grading", [${JSON.stringify({
	id: "grader", type: "multiple_choice", level: "recall", question: "Where is a sequence graded?",
	options: ["The grader", "The renderer"], correctAnswer: "The grader", explanation: "It compares the whole sequence.",
	citations: [{ path: "src/objective-quiz.ts", startLine: 18, endLine: 23, repo: "octo/quiz", sha: "2efb5a1c" }, { path: "docs/notes.md", startLine: 4, endLine: 4 }],
})}])`, { documentId: "cited", createdAt: "2026-08-10T00:00:00.000Z" });
const quiz = document.nodes[0]!;
if (quiz.type !== "quiz") throw new Error(`Unexpected ${quiz.type} node.`);
const question = quiz.questions[0]!;

describe("source citations in a question", () => {
	test("stay out of the page until the learner has answered", () => {
		expect(renderToStaticMarkup(<SharedUiDocumentRenderer document={document} />)).not.toContain("objective-quiz.ts");
		expect(renderToStaticMarkup(<Question node={question} disabled={false} />)).not.toContain("objective-quiz.ts");
	});

	test("link to the pinned lines once answered, and stay readable without a repository", () => {
		const html = renderToStaticMarkup(<Question node={question} disabled completed />);
		expect(html).toContain('href="https://github.com/octo/quiz/blob/2efb5a1c/src/objective-quiz.ts#L18-L23"');
		expect(html).toContain("src/objective-quiz.ts:18-23");
		expect(html).toContain("docs/notes.md:4");
		expect(html.match(/<a /g)).toHaveLength(1);
	});

	test("open beside the lesson when a reader is there to open them", () => {
		const html = renderToStaticMarkup(<OpenSourceContext.Provider value={() => {}}><Question node={question} disabled completed /></OpenSourceContext.Provider>);
		expect(html).not.toContain("<a ");
		expect(html.match(/<button[^>]*class="lesson-citation/g)).toHaveLength(2);
	});
});
