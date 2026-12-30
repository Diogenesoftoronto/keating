import { useState } from "react";
import type { QuestionActivity } from "../../../../../shared/codebase/index.js";
import { evidenceNow, isRested, withActivity } from "../../../keating/codebase/course-progress";
import { QuestionCard } from "../QuestionCard";
import { AskedAgain, type StepProps } from "./Step";
import { useStudy } from "./study";

/** One question of the bank inside a lesson. The card writes the answer down; the course adds what it counts as here. */
export function QuestionStep({ unit, activity, next }: StepProps<QuestionActivity>) {
	const { record, change } = useStudy();
	const before = record.activities[activity.id];
	const [rested] = useState(() => isRested(before, Date.now()));
	const [credit, setCredit] = useState(rested ? undefined : before?.credit);
	const [round, setRound] = useState(0);
	return <>
		{rested && round === 0 && credit === undefined && <AskedAgain before={before!} next={next} />}
		<QuestionCard key={round} question={activity.question} answered={credit} next={{ label: next.label, onNext: next.run }} again={() => { setCredit(undefined); setRound(round + 1); }}
			onAnswered={(earned, helped) => {
				const now = Date.now();
				setCredit(earned);
				change((current) => withActivity(current, activity.id, evidenceNow(unit, current.activities[activity.id], { hintShown: false, materialVisible: helped }, now), earned, now));
			}} />
	</>;
}
