import "../lesson/lesson.css";
import { useEffect, useRef, type ReactNode } from "react";
import { KeatingGlyph } from "../../design-system/glyphs";
import { answerForKey, answerKeys, answerLetter } from "./game";
import "./activity-game.css";

/** Controls that take letters themselves. */
const TYPING = 'input:not([type="range"], [type="checkbox"], [type="radio"]), textarea, [contenteditable="true"], [role="combobox"]';

/**
 * Makes the letter drawn on a tile (or its number) a working key while focus is anywhere inside the
 * activity, so "B, Enter" answers and moves on from the Next button. With several open questions in one
 * activity, a letter only answers the question that holds focus. Focus moves only between tiles: left on
 * another one, the next Enter would undo the pick.
 */
function useAnswerKey(index: number | undefined, disabled: boolean | undefined, onPick: () => void) {
	const tile = useRef<HTMLButtonElement>(null);
	const pick = useRef(onPick);
	useEffect(() => { pick.current = onPick; });
	useEffect(() => {
		const activity = tile.current?.closest<HTMLElement>(".activity-game, .lesson-frame");
		if (index === undefined || disabled || !activity) return;
		const onKey = (event: KeyboardEvent) => {
			const target = event.target as Element | null;
			if (event.defaultPrevented || event.repeat || answerForKey(event) !== index || target?.closest(TYPING)) return;
			const rivals = activity.querySelectorAll(`.activity-answer[data-index="${index}"]:enabled`);
			if (rivals.length > 1 && !tile.current?.parentElement?.contains(target)) return;
			event.preventDefault();
			if (target?.closest(".activity-answer")) tile.current?.focus({ preventScroll: true });
			pick.current();
		};
		activity.addEventListener("keydown", onKey);
		return () => activity.removeEventListener("keydown", onKey);
	}, [index, disabled]);
	return tile;
}

/** What a graded tile says about itself. A right answer the learner did not pick must not read like one they did. */
function verdict(status: "correct" | "wrong", selected: boolean, multiple?: boolean): string {
	if (status === "wrong") return "Your answer";
	return selected ? "Correct" : multiple ? "You missed this" : "Right answer";
}

/** A tactile choice shared by embedded learning activities. */
export function AnswerTile({ label, index, selected, disabled, status, multiple, onClick }: {
	label: string;
	index?: number;
	selected: boolean;
	disabled?: boolean;
	status?: "correct" | "wrong" | "neutral";
	multiple?: boolean;
	onClick: () => void;
}) {
	const tile = useAnswerKey(index, disabled, onClick);
	return (
		<button ref={tile} type="button" className="activity-answer" data-state={status && status !== "neutral" ? status : selected ? "selected" : "idle"}
			data-index={index} aria-keyshortcuts={index === undefined || disabled ? undefined : answerKeys(index)}
			disabled={disabled} aria-pressed={selected} onClick={onClick}>
			<span className="activity-answer-key" aria-hidden="true" data-multiple={multiple || undefined}>
				{index === undefined ? <KeatingGlyph name="ring" size={14}/> : answerLetter(index)}
			</span>
			<span className="activity-answer-copy">{label}</span>
			{status === "correct" || status === "wrong" ? <span className="lesson-verdict"><KeatingGlyph name={status === "correct" ? "check" : "x"} size={13}/>{verdict(status, selected, multiple)}</span> : null}
		</button>
	);
}

/** A solid fill on a soft track (board L1), with the mono position beside it. Never an invented game score. */
export function RoundProgress({ current, total, resolved, label = "Round progress", complete = false }: {
	current: number; total: number; resolved?: number; label?: string; complete?: boolean;
}) {
	const count = Math.max(0, Math.floor(total));
	const position = Math.min(count, Math.max(0, current));
	const done = complete ? count : position;
	// The fill reaches the question being answered, so "Question 1 of 1" reads as a full bar.
	const reach = complete ? count : Math.min(count, position + 1);
	return <div className="lesson-round">
		<span className="lesson-progress" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={count} aria-valuenow={done} aria-valuetext={`${done} of ${count}`}>
			<i style={{ width: `${count > 0 ? reach / count * 100 : 0}%` }}/>
		</span>
		{resolved !== undefined && <span className="lesson-sr">{resolved} answered or skipped</span>}
		<small>{complete ? `${count} of ${count} complete` : `Question ${Math.min(position + 1, count)} of ${count}`}</small>
	</div>;
}

export function CompletionMark({ children, detail }: { children: ReactNode; detail?: ReactNode }) {
	return (
		<div className="activity-completion" role="status" data-glyph-host>
			<span className="activity-completion-symbol" aria-hidden="true"><KeatingGlyph name="check" size={27} /></span>
			<div><strong>{children}</strong>{detail ? <p>{detail}</p> : null}</div>
		</div>
	);
}
