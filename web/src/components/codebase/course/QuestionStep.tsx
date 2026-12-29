import { useState } from "react";
import type { QuestionActivity } from "../../../../../shared/codebase/index.js";
import { recallOpensAt } from "../../../../../shared/evidence";
import { evidenceNow, withActivity } from "../../../keating/codebase/course-progress";
import { QuestionCard } from "../QuestionCard";
import type { StepProps } from "./Step";
import { useStudy } from "./study";

/** One question of the bank inside a lesson. The card writes the answer down; the course adds what it counts as here. */
export function QuestionStep({ unit, activity, next }: StepProps<QuestionActivity>) {
	const { record, change } = useStudy();
	const before = record.activities[activity.id];
	const [credit, setCredit] = useState(before?.credit);
	const [round, setRound] = useState(0);
	const fresh = before !== undefined && Date.now() < recallOpensAt(before.at);
	return <QuestionCard key={round} question={activity.question} answered={credit} fresh={fresh} next={{ label: next.label, onNext: next.run }} again={() => { setCredit(undefined); setRound(round + 1); }}
		onAnswered={(earned, helped) => {
			const now = Date.now();
			setCredit(earned);
			change((current) => withActivity(current, activity.id, evidenceNow(unit, current.activities[activity.id], { hintShown: false, materialVisible: helped }, now), earned, now));
		}} />;
}
