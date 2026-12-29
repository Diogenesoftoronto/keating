import { passMark } from "../../../../../shared/codebase/index.js";
import { Button, Card } from "../../../design-system/kit";
import { isRecalled, lessonsToRevisit, resultOf, withSittingBegun, type UnitStanding } from "../../../keating/codebase/course-progress";
import { CodeSpans } from "../../lesson/CodeSpans";
import { ago, plural } from "../labels";
import { useStudy } from "./study";
import { capital, inWords, scoreWords, whenOpens } from "./words";

/** How the last try went, without a word on what the learner "is". */
function lastTime(standing: UnitStanding): string | undefined {
	const { latest } = standing;
	if (!latest) return undefined;
	const score = scoreWords(latest.credits);
	return latest.helped ? `Last time you looked something up on the way, so your ${score} counted as practice.` : `Last time you had ${score}, and it takes ${resultOf(latest).needed}.`;
}

/** What the checkpoint of a unit asks, what it would show, and when it may be taken. */
export function CheckPanel({ standing }: { standing: UnitStanding }) {
	const { record, now, change, go } = useStudy();
	const { unit, lessons, open, latest, shownAt, recalledAt, misses, next } = standing;
	const { set, purpose, from } = next;
	const asked = set.activities.length;
	const again = record.sittings[unit.id]?.some((sitting) => set.activities.some((one) => Object.hasOwn(sitting.credits, one.id)));
	const isReady = from <= now;
	const begin = () => {
		const at = Date.now();
		change((current) => withSittingBegun(current, unit, set, purpose, at));
		go({ check: unit.id });
	};
	const rules = "Opening or searching the code, or asking Keating in between, turns it into practice.";
	const opens = `The next one opens ${whenOpens(from, now)}, so that it asks what you know and not what you just saw.`;
	const [title, text, label] = open
		? ["You have begun the checkpoint", `${capital(plural(unit.checkpoint.find((one) => one.id === open.set)!.activities.filter((one) => Object.hasOwn(open.credits, one.id)).length, "answer"))} given, and your place is kept.`, "Go on with it"]
		: recalledAt !== undefined ? ["Shown, and still known later", `You showed this unit ${ago(shownAt!, now)} and again from memory ${ago(recalledAt, now)}.`]
		: shownAt !== undefined && !isRecalled(unit) ? ["Shown", `You planned a change without help ${ago(shownAt, now)}.`]
		: shownAt !== undefined ? isReady
			? ["Is it still there?", `You showed this unit ${ago(shownAt, now)}. ${capital(plural(asked, "question"))} ${again ? "ask" : "you have not seen ask"} what stayed. ${rules}`, "Answer from memory"]
			: ["Shown", `You showed this unit ${ago(shownAt, now)}. It is asked again ${whenOpens(from, now)}, to see what stays. Until then there is nothing to do here.`]
		: misses ? ["Not shown yet", `${lastTime(standing)} ${isReady ? again ? "You have rested from these questions, so they can be asked again." : "The next one asks different questions." : opens}`, isReady ? "Try again" : undefined]
		: ["The checkpoint", `${capital(inWords(asked))} questions you have not seen, some about code the lessons do not open. ${capital(inWords(passMark(asked)))} right, without help, shows this unit. ${rules}`, "Begin"];
	const revisit = misses && latest && !open ? lessonsToRevisit(unit, latest) : [];
	return <Card as="section" tone="hard" className="cc-check-panel" aria-label="Checkpoint">
		<h3>{title}</h3>
		<p>{text}</p>
		{revisit.length > 0 && <p>Worth another look first: {revisit.map((lesson, at) => <span key={lesson.id}>{at > 0 && " and "}<button type="button" className="cb-link" onClick={() => go({ lesson: lesson.id, step: lesson.activities[0]!.id })}><CodeSpans text={lesson.title} /></button></span>)}.</p>}
		{label && <div className="cb-actions"><Button variant="primary" glyph="right" onClick={open ? () => go({ check: unit.id }) : begin}>{label}</Button>
			{!open && !misses && shownAt === undefined && lessons.some((lesson) => !lesson.isDone) && <span className="cb-faint">Know this part already? Take it now and skip the lessons.</span>}</div>}
	</Card>;
}
