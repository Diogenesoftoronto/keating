import { Button, Card } from "../../../design-system/kit";
import { withSittingBegun, type UnitStanding } from "../../../keating/codebase/course-progress";
import { CodeSpans } from "../../lesson/CodeSpans";
import { panelWords } from "./check-words";
import { useStudy } from "./study";

/** What the checkpoint of a unit asks, what it would show, and when it may be taken. */
export function CheckPanel({ standing }: { standing: UnitStanding }) {
	const { record, now, change, go } = useStudy();
	const { unit, open, next: { set, purpose } } = standing;
	const begin = () => {
		const at = Date.now();
		change((current) => withSittingBegun(current, unit, set, purpose, at));
		go({ check: unit.id });
	};
	const { title, text, label, revisit, aside } = panelWords(standing, record, now);
	return <Card as="section" tone="hard" className="cc-check-panel" aria-label="Checkpoint">
		<h3>{title}</h3>
		<p>{text}</p>
		{revisit.length > 0 && <p>Worth another look first: {revisit.map((lesson, at) => <span key={lesson.id}>{at > 0 && " and "}<button type="button" className="cb-link" onClick={() => go({ lesson: lesson.id, step: lesson.activities[0]!.id })}><CodeSpans text={lesson.title} /></button></span>)}.</p>}
		{label && <div className="cb-actions"><Button variant="primary" glyph="right" onClick={open ? () => go({ check: unit.id }) : begin}>{label}</Button>
			{aside && <span className="cb-faint">{aside}</span>}</div>}
	</Card>;
}
