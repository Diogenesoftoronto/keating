/**
 * One quiz question: prompt row (with reframe, read-aloud, bookmark and timing
 * chips), the answer input for its type, and the partial-credit badge. Used both
 * for the live question and for each revealed question in the review list.
 */
import { KeatingGlyph } from "../../design-system/glyphs";
import { useMemo } from "react";
import { IconButton } from "../../design-system/kit";
import type { QuizQuestion } from "../../keating/core";
import { formatQuizDuration, isQuickQuizAnswer } from "./game";
import {
	ChoiceOptions,
	DropdownAnswer,
	MultiSelectOptions,
	SliderAnswer,
	TextAnswer,
} from "./QuestionAnswerInputs";
import { MultiBlankFillIn } from "./MultiBlankFillIn";
import { QuizResultBadge } from "./QuizResultBadge";
import { ReframeToggle } from "./ReframeToggle";
import { showsBinaryResult } from "./quiz-presentation";
import { isCorrect, questionCredit } from "./quiz-scoring";

export interface QuestionCardProps {
	q: QuizQuestion;
	index: number;
	answer: string;
	onChange: (val: string) => void;
	revealed: boolean;
	timeMs?: number;
	timedOut?: boolean;
	bookmarked: boolean;
	onToggleBookmark: () => void;
	onSpeak: () => void;
	reframeMode?: string | null;
	onReframe?: (mode: string | null) => void;
}

/** Comma-separated multi-select answer to its selected options. */
function parseMultiSelected(answer: string): string[] {
	return answer.split(",").map((s) => s.trim()).filter(Boolean);
}

/** Toggles `opt` in a comma-separated multi-select answer. */
function toggleMultiAnswer(selected: string[], opt: string): string {
	const set = new Set(selected);
	if (set.has(opt)) set.delete(opt);
	else set.add(opt);
	return Array.from(set).join(",");
}

function requestReframe(q: QuizQuestion, mode: string | null) {
	// If the selected mode has no pre-generated reframe, request one from the agent
	if (mode && !q.reframes?.[mode]) {
		window.dispatchEvent(
			new CustomEvent("keating:quiz-reframe-requested", {
				detail: { questionId: q.id, mode, topic: q.question },
			})
		);
	}
}

function QuestionActions({ q, revealed, timeMs, timedOut, answer, bookmarked, onToggleBookmark, onSpeak }: {
	q: QuizQuestion;
	revealed: boolean;
	timeMs?: number;
	timedOut: boolean;
	answer: string;
	bookmarked: boolean;
	onToggleBookmark: () => void;
	onSpeak: () => void;
}) {
	const quick = revealed && isQuickQuizAnswer({ timeMs, timeLimitSeconds: q.timeLimit, answered: Boolean(answer.trim()), timedOut });
	return (
		<div className="quiz-card-actions">
			<IconButton glyph="speaker" label="Read question aloud" size="sm" onClick={onSpeak} />
			<IconButton glyph="bookmark" label={bookmarked ? "Remove bookmark" : "Bookmark question"} size="sm" pressed={bookmarked} onClick={onToggleBookmark} />
			{revealed && timedOut ? <span className="quiz-meta">Timed out</span> : null}
			{quick ? <span className="quiz-meta" title="Answered within the first quarter of the time budget. Timing does not indicate correctness.">Quick answer</span> : null}
			{revealed && typeof timeMs === "number" && (
				<span className="quiz-meta">
					<KeatingGlyph name="clock" size={13} />
					<span aria-label={`Time on question: ${timeMs} milliseconds`}>{formatQuizDuration(timeMs)}</span>
				</span>
			)}
		</div>
	);
}

export function QuestionCard({
	q,
	index,
	answer,
	onChange,
	revealed,
	timeMs,
	timedOut = false,
	bookmarked,
	onToggleBookmark,
	onSpeak,
	reframeMode,
	onReframe,
}: QuestionCardProps) {
	const credit = questionCredit(q, answer);
	const correct = isCorrect(q, answer);
	const wrong = Boolean(revealed && answer.trim() && !correct);
	const binaryCorrect = credit >= 1;
	const isMultiBlankFillIn = q.type === "fill_in" && !!q.blanks?.length;

	const displayQuestion = useMemo(() => {
		if (reframeMode && q.reframes?.[reframeMode]) {
			return q.reframes[reframeMode];
		}
		return q.question;
	}, [q, reframeMode]);

	const reframeModes = useMemo(() => {
		if (!q.reframes) return [];
		return Object.keys(q.reframes);
	}, [q.reframes]);

	const selectedMulti = useMemo(() => {
		if (q.type !== "multi_select") return [];
		return parseMultiSelected(answer);
	}, [answer, q.type]);

	return (
		<div className="quiz-card">
			<div className="quiz-card-head">
				<div className="quiz-card-prompt">
					{revealed ? (
						<span className="quiz-meta">
							{index + 1} · {q.level}
						</span>
					) : null}
					<div>
						{isMultiBlankFillIn ? (
							<div className="quiz-card-prompt">
								<MultiBlankFillIn
									question={displayQuestion}
									blanks={q.blanks ?? []}
									answer={answer}
									onChange={onChange}
									revealed={revealed}
									correctAnswers={q.correctAnswers ?? [q.correctAnswer]}
								/>
							</div>
						) : (
							<p className="activity-prompt">{displayQuestion}</p>
						)}
						{revealed && (credit === 0 || credit === 1) && showsBinaryResult(q) && <QuizResultBadge correct={binaryCorrect} />}
					</div>
					{reframeModes.length > 0 && !revealed && onReframe && (
						<ReframeToggle
							modes={reframeModes}
							active={reframeMode ?? null}
							onChange={(mode) => {
								onReframe(mode);
								requestReframe(q, mode);
							}}
						/>
					)}
				</div>
				<QuestionActions
					q={q}
					revealed={revealed}
					timeMs={timeMs}
					timedOut={timedOut}
					answer={answer}
					bookmarked={bookmarked}
					onToggleBookmark={onToggleBookmark}
					onSpeak={onSpeak}
				/>
			</div>

			{q.type === "multiple_choice" && q.options && (
				<ChoiceOptions q={q} answer={answer} revealed={revealed} onChange={onChange} options={q.options} layout="grid" />
			)}

			{q.type === "multi_select" && q.options && (
				<MultiSelectOptions
					q={q}
					selected={selectedMulti}
					revealed={revealed}
					onToggle={(opt) => onChange(toggleMultiAnswer(selectedMulti, opt))}
				/>
			)}

			{(q.type === "short_answer" || q.type === "fill_in" || q.type === "transfer") && !isMultiBlankFillIn && (
				<TextAnswer q={q} answer={answer} revealed={revealed} correct={correct} wrong={wrong} credit={credit} onChange={onChange} />
			)}

			{q.type === "true_false" && (
				<ChoiceOptions q={q} answer={answer} revealed={revealed} onChange={onChange} options={["True", "False"]} layout="row" />
			)}

			{q.type === "slider" && (
				<SliderAnswer q={q} answer={answer} revealed={revealed} label={displayQuestion} onChange={onChange} />
			)}

			{q.type === "dropdown" && q.options && (
				<DropdownAnswer q={q} answer={answer} revealed={revealed} correct={correct} label={displayQuestion} onChange={onChange} />
			)}

			{/* The tiles and blanks above already mark the right answer; this says why. Other types carry their own note. */}
			{revealed && q.explanation && (q.type === "multiple_choice" || q.type === "multi_select" || q.type === "true_false" || isMultiBlankFillIn) && (
				<div className="quiz-reveal"><KeatingGlyph name="bulb" size={13} /><p>{q.explanation}</p></div>
			)}

			{/* Partial credit badge */}
			{revealed && credit < 1 && credit > 0 && (
				<div className="lesson-verdict" data-result="partial"><KeatingGlyph name="minus" size={13}/>Partly · {Math.round(credit * 100)}%</div>
			)}
		</div>
	);
}
