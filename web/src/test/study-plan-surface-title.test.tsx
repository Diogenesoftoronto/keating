import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { OpenUIPreview } from "../components/OpenUIPreview";
import type { UiDocument } from "@keating/learner-contracts";
import { SharedUiDocumentRenderer } from "../keating/openui/shared-renderer";
import { sharedMessageBlocks } from "../pages/SharedSession";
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

type PlanHeadingCase = {
	name: string;
	title: string;
	planTitle?: string;
	extraPlan?: string;
	intro?: string;
	overview?: string;
	headings: string[];
};

const headingCases: PlanHeadingCase[] = [
	{ name: "exact title with supporting node", title: "Fractions", planTitle: "Fractions", headings: ["Fractions"] },
	{ name: "for prefix", title: "Study plan for fractions", planTitle: "Fractions", headings: ["Fractions"] },
	{ name: "colon prefix", title: "Study plan: Fractions", planTitle: "Fractions", headings: ["Fractions"] },
	{ name: "hyphen prefix", title: "Study plan - Fractions", planTitle: "Fractions", headings: ["Fractions"] },
	{ name: "en dash prefix", title: "Study plan – Fractions", planTitle: "Fractions", headings: ["Fractions"] },
	{ name: "em dash prefix", title: "Study plan — Fractions", planTitle: "Fractions", headings: ["Fractions"] },
	{ name: "plan suffix", title: "Fractions — Lesson plan", planTitle: "Fractions", headings: ["Fractions"] },
	{ name: "default plan title", title: "Study plan", headings: ["Study plan"] },
	{ name: "slashes and hyphens", title: "A/B", planTitle: "A-B", headings: ["A/B", "A-B"] },
	{ name: "math operators", title: "x - 3", planTitle: "x + 3", headings: ["x - 3", "x + 3"] },
	{ name: "en dash used as a negative sign", title: "Study plan –3 to 3", planTitle: "3 to 3", headings: ["Study plan –3 to 3", "3 to 3"] },
	...[".5 to 1", "x", "π", "(a+b)"].map(topic => ({
		name: `en dash as a sign before ${topic}`, title: `Study plan –${topic}`, planTitle: topic,
		headings: [`Study plan –${topic}`, topic],
	})),
	{ name: "public title and lede stay literal", title: "Costs of $5 and $9", planTitle: "Budget", intro: "1999. A year to remember.", headings: ["Costs of $5 and $9", "Budget"] },
	{ name: "programming languages", title: "C++", planTitle: "C#", headings: ["C++", "C#"] },
	{ name: "inequality in title and lede", title: "x < 3", planTitle: "x > 3", intro: "Negative side.", overview: "Positive side.", headings: ["x &lt; 3", "x &gt; 3"] },
	{ name: "distinct title and repeated lede", title: "Getting started", planTitle: "Fractions", intro: "Start with a diagram.", overview: "Start with a diagram.", headings: ["Getting started", "Fractions"] },
	{ name: "repeated title and distinct lede", title: "Fractions", planTitle: "Fractions", intro: "Start with a diagram.", overview: "Times are estimates.", headings: ["Fractions"] },
	{ name: "two plans", title: "Math course", planTitle: "Fractions", extraPlan: "Decimals", headings: ["Math course", "Fractions", "Decimals"] },
];

test.each(headingCases)("study plan headings in live and shared replies: $name", row => {
	const items = [{ id: "first-step", title: "Try an example", status: "not_started" as const }];
	const document: UiDocument = {
		schemaVersion: 1, id: "plan-surface", revision: 0, lifecycle: "ready",
		supportedSurfaces: ["web"], retention: "workspace",
		createdAt: "2026-12-04T00:00:00.000Z", updatedAt: "2026-12-04T00:00:00.000Z",
		title: row.title, description: row.intro,
		nodes: [
			{ type: "markdown", id: "support", markdown: "Supporting example." },
			{ type: "study-plan", id: "plan", title: row.planTitle, overview: row.overview, items },
			...(row.extraPlan ? [{ type: "study-plan" as const, id: "extra-plan", title: row.extraPlan, items }] : []),
		],
	};
	const live = renderToStaticMarkup(<SharedUiDocumentRenderer document={document} />);
	// The stored document schema requires a title; the source compiler supplies the default.
	const sharedBody = row.planTitle === undefined
		? ["```openui id=plan-surface lifecycle=workspace",
			'root = LearningSurface([example, plan], "Study plan", "", "workspace")',
			'example = Explanation("Supporting example.")',
			'plan = StudyPlan("plan", null, [{ id: "first-step", title: "Try an example" }], "workspace")',
			"```"].join("\n")
		: ["```openui-json id=plan-surface", JSON.stringify(document), "```"].join("\n");
	const sharedMessage = { role: "assistant", content: sharedBody };
	const shared = renderToStaticMarkup(<OpenUIPreview blocks={sharedMessageBlocks(sharedMessage)} />);
	const liveHeadings = [...live.matchAll(/<(?:h3 class="lesson-document__title"|strong)>([^<]+)<\/(?:h3|strong)>/g)]
		.map(match => match[1]).filter(heading => heading !== "Try an example");
	expect(liveHeadings).toEqual(row.headings);
	expect(count(shared, 'data-openui-preview="study-plan"')).toBe(row.extraPlan ? 2 : 1);
	expect(count(shared, ">Supporting example.<")).toBe(1);
	for (const heading of row.headings) expect(count(shared, `>${heading}<`)).toBe(1);
	if (liveHeadings.length === 1) expect(shared).not.toContain("<h3");
	for (const description of new Set([row.intro, row.overview].filter(Boolean))) {
		expect(count(live, `>${description}<`)).toBe(1);
		expect(count(shared, `>${description}<`)).toBe(1);
	}
});

test("compiled OpenUI keeps the surface lede when the plan has no overview", () => {
	const program = plan("Developing the concept proposal", "");
	const html = renderToStaticMarkup(<KeatingOpenUIRenderer program={program} metadata={metadata} sourceComplete />);
	expect(count(html, "Developing the concept proposal")).toBe(1);
	expect(html).toContain("A short path from the early sketch");
});
