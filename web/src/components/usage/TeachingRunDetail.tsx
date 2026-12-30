import { css, cx } from "../../../styled-system/css";
import { Button, Card, Chip, DefinitionList, Note } from "../../design-system/kit";
import { LearningShell } from "../LearningInsightsHeader";
import type { TeachingRun } from "../../keating/teaching-runs";

const page = css({ minH: "100vh", bg: "var(--paper)", color: "var(--ink)" });
const percent = (value: number | null) => value === null ? "Unknown" : `${Math.round(value * 100)}%`;

/** One saved run: what was tried, what came of it, on how much, and the report as it was written. */
export function TeachingRunDetail({ run, onBack }: { run: TeachingRun; onBack: () => void }) {
	return <div className={cx("retro-layout", "retro-page", page)}><LearningShell current="activity" controls={<Button size="sm" variant="ghost" glyph="left" onClick={onBack}>Back to usage</Button>}>
		<main className="lr-dashboard">
			<Card as="section" className="lr-card">
				<header><h1>{run.title}</h1><Chip>{run.kind === "experiment" ? "Teaching experiment" : "Prompt proposal"}</Chip></header>
				<p>{run.outcome}</p>
				<p className="lr-caption">{new Date(run.at).toLocaleString()} · {run.basis}.</p>
				<Note glyph="alert">{run.kind === "experiment"
					? "The learners in these conversations were made up, and a model judged the replies. Nothing here shows that people learn more."
					: "The score is about how the prompt is worded. Nothing here shows that people learn more."}</Note>
			</Card>
			{run.tried && <Card as="section" className="lr-card">
				<header><h2>What was tried</h2></header>
				<DefinitionList items={[{ term: "Why", detail: run.tried.hypothesis }, { term: "Rule for the tutor", detail: run.tried.instructions }]}/>
			</Card>}
			{run.checks.map((check) => <Card as="section" className="lr-card" key={check.label}>
				<header><h2>{check.label}</h2><Chip>{check.passed ? "Passed" : "Not passed"}</Chip></header>
				<DefinitionList items={[
					{ term: "Average before", detail: percent(check.before) }, { term: "Average after", detail: percent(check.after) },
					{ term: "Went better", detail: check.better }, { term: "Went worse", detail: check.worse }, { term: "Stayed the same", detail: check.same },
				]}/>
				<p className="lr-caption">The average is the share of the judge’s points a reply met. The counts are kinds of conversation.</p>
			</Card>)}
			<details className="lr-disclosure"><summary>The report as it was written</summary><pre className="lr-report">{run.report}</pre></details>
		</main>
	</LearningShell></div>;
}
