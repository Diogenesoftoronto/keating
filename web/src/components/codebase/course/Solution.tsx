import type { ArrangeActivity, CheckedActivity, Citation, CodebaseQuestion } from "../../../../../shared/codebase/index.js";
import { splitSource } from "../../../keating/codebase/text";
import { CodeSpans } from "../../lesson/CodeSpans";
import { CodeExcerpt } from "../code-text";
import { CodeProse } from "../CodeProse";
import { useDesk, useFileText } from "../desk";
import { Key, QuestionProof } from "../QuestionCard";
import { Snippet } from "./Snippet";

/** A function as the repository has it. Until its file is here the statements stand in order without line numbers, which blank lines would make wrong. */
export function AsWritten({ activity }: { activity: ArrangeActivity }) {
	const { head, tail, blocks, order, language, symbol, citation: { path, startLine, endLine } } = activity;
	const file = useFileText(useDesk().texts, path);
	if (file.status === "ready") return <CodeExcerpt text={splitSource(file.text).slice(startLine - 1, endLine).join("\n")} path={path} language={language} startLine={startLine} label={`${symbol} as it is written`} />;
	return <div className="cb-excerpt cc-plain"><Snippet text={[head, ...order.map((id) => blocks.find((block) => block.id === id)!.text), tail].filter(Boolean).join("\n")} language={language} path={path} /></div>;
}

function Lines({ at }: { at: Citation }) {
	const { open } = useDesk();
	return <button type="button" className="cb-link" onClick={() => open({ path: at.path, startLine: at.startLine, endLine: at.endLine })}>{at.path}:{at.startLine}</button>;
}

/** The choices that were right, in the words the question used. */
function RightChoices({ question }: { question: CodebaseQuestion }) {
	const { choices = [], correctAnswer, correctAnswers } = question.question;
	const right = choices.filter((choice) => choice.id === correctAnswer || correctAnswers?.includes(choice.id));
	if (!right.length || question.mutation) return null;
	return <ul className="cc-right">{right.map((choice) => <li key={choice.id}><CodeSpans text={choice.label} /></li>)}</ul>;
}

/** The right answer to something a checkpoint asked, and the lines that settle it. */
export function Solution({ activity }: { activity: CheckedActivity }) {
	switch (activity.kind) {
		case "question": {
			const { question } = activity;
			const [proof] = question.citations;
			return <><RightChoices question={question} /><Key question={question.question} />
				{question.question.explanation && <p><CodeProse text={question.question.explanation} from={proof && { path: proof.path, line: proof.startLine }} /></p>}
				<QuestionProof question={question} /></>;
		}
		case "arrange": return <><p><CodeProse text={activity.explanation} from={{ path: activity.citation.path, line: activity.citation.startLine }} /></p><AsWritten activity={activity} /><Lines at={activity.citation} /></>;
		case "wire": {
			const label = (id: string) => activity.nodes.find((node) => node.id === id)?.label ?? id;
			return <ul className="cc-right">{activity.missing.map((arrow) => <li key={`${arrow.from}>${arrow.to}`}><b>{label(arrow.from)}</b> uses <b>{label(arrow.to)}</b> <Lines at={arrow.citation} /></li>)}</ul>;
		}
		case "impact": return <><p><CodeProse text={activity.explanation} from={{ path: activity.citation.path, line: activity.citation.startLine }} /></p>
			<ul className="cc-right">{activity.candidates.map(({ path, use }) => use && <li key={path}><Lines at={use} /></li>)}</ul></>;
	}
}
