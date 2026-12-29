import { useRef, useState } from "react";
import { Button, Field, Kbd, Loading, Note, Prose, TextArea } from "../../design-system/kit";
import { COURSE_LIMITS, type CourseEvidence, type Verdict } from "../../keating/self-paced/contract";
import { MarkdownBlock } from "../MarkdownBlock";
import { readAnswerDraft, writeAnswerDraft } from "./answer-draft";
import { Attempt } from "./Attempt";
import type { QuestionProps } from "./KeyedQuestion";
import { Passages } from "./Source";
import { useTask } from "./words";

const COMPARED: ReadonlyArray<{ verdict: Verdict; label: string }> = [
	{ verdict: "met", label: "It says all of this" },
	{ verdict: "partly", label: "It says some of this" },
	{ verdict: "not-met", label: "It says something else" },
];

/**
 * A question answered in words. The answer is saved first, then read by the
 * judge of this device if there is one. Either way the learner sees what a good
 * answer contains and can say how theirs compares, which counts as help at most.
 */
export function OpenQuestion({ courseId, heading, question, attempts, passages, source, note, onSubmit, onRead, onCompare, onChanged }: Omit<QuestionProps, "onSubmit"> & {
	courseId: string;
	onSubmit(answer: string, isHinted: boolean, onSaved: () => void): Promise<CourseEvidence>;
	/** Has a saved answer read. */
	onRead(record: CourseEvidence): Promise<CourseEvidence>;
	onCompare(record: CourseEvidence, verdict: Verdict): Promise<unknown>;
}) {
	const [answer, setText] = useState(() => readAnswerDraft(courseId, question.id));
	const [isHinted, setHinted] = useState(false);
	const [unread, setUnread] = useState<string>();
	const { isBusy, error, run } = useTask(onChanged);
	const written = useRef(answer);
	/** Answers that were settled before this was opened. */
	const settled = useRef(new Set(attempts.filter(({ verdict }) => verdict).map(({ id }) => id)));
	const last = attempts.at(-1);

	const setAnswer = (value: string) => {
		written.current = value;
		setText(value);
		writeAnswerDraft(courseId, question.id, value);
	};
	const submit = () => {
		const submitted = written.current;
		let isSaved = false;
		return run(async () => {
			const { id, verdict, judgement } = await onSubmit(submitted, isHinted, () => {
				isSaved = true;
				// The learner may have gone on typing, here or in a copy of this activity opened since.
				if (written.current === submitted && readAnswerDraft(courseId, question.id, submitted) === submitted) setAnswer("");
			});
			if (!verdict && !judgement) setUnread(id);
		}, () => isSaved ? "Your answer is saved, but it could not be read. Compare it yourself, or have it read again." : "Your answer could not be saved. It is still here, so try again.");
	};
	const read = (record: CourseEvidence) => run(async () => {
		const { judgement } = await onRead(record);
		setUnread(judgement ? undefined : record.id);
	}, "It could not be read this time either. Your answer is still saved.");

	return <section className="self-paced__question" aria-label={heading}>
		<h4>{heading}</h4>
		<Prose className="self-paced__prompt"><MarkdownBlock content={question.prompt} /></Prose>
		{isHinted && <Note><strong>Hint</strong> {question.hint}</Note>}
		<Field label="Your answer" hint={note}>
			<TextArea rows={3} maxLength={COURSE_LIMITS.answer} value={answer} onChange={(event) => setAnswer(event.target.value)} onKeyDown={(event) => {
				if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && !isBusy && answer.trim()) { event.preventDefault(); void submit(); }
			}} />
		</Field>
		<footer className="lesson-foot sp-footer">
			{question.hint && !isHinted && <Button glyph="bulb" variant="ghost" onClick={() => setHinted(true)}>Show a hint</Button>}
			<small className="self-paced__kbd-hint"><Kbd>Ctrl</Kbd> + <Kbd>Enter</Kbd> also submits</small>
			<Button variant="primary" disabled={isBusy || !answer.trim()} onClick={() => void submit()}>Submit answer</Button>
		</footer>
		{error && <p className="self-paced__alert" role="alert">{error}</p>}
		{last && <>
			<ol className="self-paced__attempts" aria-label="Your answers" aria-live="polite">{attempts.map((record) => <Attempt key={record.id} record={record} isNew={!settled.current.has(record.id)}>
				{record === last && isBusy && !record.verdict && <Loading size="inline" label="A model is reading your answer" />}
				{record === last && !isBusy && !record.verdict && !record.judgement && (unread === record.id
					? <p className="self-paced__hint">No model here can read answers. Compare it yourself.</p>
					: <Button variant="line" onClick={() => void read(record)}>Have it read</Button>)}
			</Attempt>)}</ol>
			{question.rubric && <section className="sp-rubric" aria-label="What a good answer contains">
				<h4>What a good answer contains</h4>
				<Prose><MarkdownBlock content={question.rubric} /></Prose>
				<Passages passages={passages} source={source} />
				{!last.verdict && !isBusy && <div className="self-paced__actions" role="group" aria-label="How does your answer compare?">
					{COMPARED.map(({ verdict, label }) => <Button key={verdict} variant="line" onClick={() => void run(() => onCompare(last, verdict), "That could not be saved. Try again.")}>{label}</Button>)}
				</div>}
				{!last.verdict && <small>Comparing for yourself is practice. It counts as answered with help.</small>}
			</section>}
		</>}
	</section>;
}
