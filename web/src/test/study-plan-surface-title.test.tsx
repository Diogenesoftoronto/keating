import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { OpenUIPreview } from "../components/OpenUIPreview";
import { buildOpenUIPreview } from "../keating/openui/preview";
import { KeatingOpenUIRenderer } from "../keating/openui/renderer";

const metadata = { id: "concept-proposal-path", lifecycle: "workspace" as const, revision: 0 };
const plan = (surfaceTitle: string, overview: string) => [
	`root = LearningSurface([proposalPlan], ${JSON.stringify(surfaceTitle)}, "A short path from the early sketch to a clear proposal.", "workspace")`,
	`proposalPlan = StudyPlan("concept-proposal-path", "Developing the concept proposal", [`,
	`{ id: "audience", title: "Define the reader and the ask", estimatedMinutes: 15 },`,
	`{ id: "thesis", title: "State the concept in a few sentences", dependsOn: ["audience"], estimatedMinutes: 20 }`,
	`], "workspace", ${JSON.stringify(overview)})`,
].join("\n");
const count = (html: string, text: string) => html.split(text).length - 1;

describe("a study plan surface", () => {
	test("shows the plan's title once, in the plan frame", () => {
		const html = renderToStaticMarkup(<KeatingOpenUIRenderer program={plan("Developing the concept proposal", "Times are estimates.")} metadata={metadata} sourceComplete />);
		expect(count(html, "Developing the concept proposal")).toBe(1);
		expect(html).not.toContain("lesson-document__title");
		expect(html).toContain("lesson-frame");
		expect(html).toContain("Times are estimates.");
		expect(html).toContain("A short path from the early sketch");
	});

	test("keeps the surface description when the plan has no overview of its own", () => {
		const html = renderToStaticMarkup(<KeatingOpenUIRenderer program={plan("Developing the concept proposal", "")} metadata={metadata} sourceComplete />);
		expect(count(html, "Developing the concept proposal")).toBe(1);
		expect(html).toContain("A short path from the early sketch");
	});

	test("the plan card owns its repeated heading alongside supporting nodes in the lesson and share projection", () => {
		const program = plan("Study plan for Developing the Concept Proposal", "A short path from the early sketch to a clear proposal.")
			.replace("[proposalPlan]", "[intro, proposalPlan]")
			+ '\nintro = Explanation("Write for a specific audience.")';
		const html = renderToStaticMarkup(<KeatingOpenUIRenderer program={program} metadata={metadata} sourceComplete />);
		expect(html).not.toContain("Study plan for Developing the Concept Proposal");
		expect(html).not.toContain("lesson-document__lede");
		expect(count(html, "Developing the concept proposal")).toBe(1);
		expect(count(html, "A short path from the early sketch")).toBe(1);
		expect(html).toContain("Define the reader and the ask");
		expect(html).toContain("Write for a specific audience.");

		const blocks = buildOpenUIPreview(["```openui lifecycle=workspace id=concept-proposal-path", program, "```"].join("\n"));
		const shared = renderToStaticMarkup(<OpenUIPreview blocks={blocks} />);
		expect(shared).toContain('data-openui-preview="study-plan"');
		expect(count(shared, "Developing the concept proposal")).toBe(1);
		expect(shared).not.toContain("Study plan for Developing the Concept Proposal");
	});

	test("keeps lesson context that has different wording and purpose from the plan", () => {
		const program = plan("Your next two weeks", "Times are estimates.").replace("[proposalPlan]", "[intro, proposalPlan]")
			+ '\nintro = Explanation("Write for a specific audience.")';
		const html = renderToStaticMarkup(<KeatingOpenUIRenderer program={program} metadata={metadata} sourceComplete />);
		expect(html).toContain("Your next two weeks");
		expect(html).toContain("Developing the concept proposal");
		expect(html).toContain("A short path from the early sketch");
		expect(html).toContain("Times are estimates.");
	});

	test("preserves symbols in distinct lesson headings and overviews", () => {
		const program = plan("C++", "For values where x > 1.")
			.replace("Developing the concept proposal", "C#")
			.replace("A short path from the early sketch to a clear proposal.", "For values where x < 1.");
		const html = renderToStaticMarkup(<KeatingOpenUIRenderer program={program} metadata={metadata} sourceComplete />);
		expect(html).toContain("C++");
		expect(html).toContain("C#");
		expect(html).toContain("x &lt; 1");
		expect(html).toContain("x &gt; 1");
	});

	test.each([
		"Study plan — Developing the concept proposal",
		"Study plan - Developing the concept proposal",
		"Developing the concept proposal — Study plan",
		"Developing the concept proposal: Lesson plan",
	])("deduplicates conventional plan separators in %s", surfaceTitle => {
		const html = renderToStaticMarkup(<KeatingOpenUIRenderer program={plan(surfaceTitle, "")} metadata={metadata} sourceComplete />);
		expect(count(html, "Developing the concept proposal")).toBe(1);
		expect(html).not.toContain("lesson-document__title");
	});
});
