import { KeatingGlyph } from "../../design-system/glyphs";
import { Button, Card, Chip } from "../../design-system/kit";
import {
	ASSIGNMENT_STATUS_LABEL,
	describeDue,
	nextStepLabel,
	type AssignmentEntry,
} from "../../keating/homework/open-assignments";
import { PrintAssignmentButton } from "./PrintAssignmentButton";

const KIND_LABEL: Record<AssignmentEntry["kind"], string> = {
	assignment: "Assignment",
	practice: "Practice",
	draft: "Draft",
	fieldwork: "Fieldwork",
	connect: "Connect",
	person: "Person brief",
};

const ITEM_NOUN: Record<AssignmentEntry["kind"], string> = {
	assignment: "steps",
	practice: "exercises",
	draft: "steps",
	fieldwork: "protocol steps",
	connect: "ways to share",
	person: "questions",
};

function AssignmentRow({ entry, now, onOpen }: { entry: AssignmentEntry; now: number; onOpen: (entry: AssignmentEntry) => void }) {
	const due = describeDue(entry.dueAt, now);
	const answers = entry.draft ? { submission: entry.draft.submission, notes: entry.draft.notes } : entry.submission ? { submission: entry.submission.text } : undefined;
	return <li className="cu-item cu-task" data-assignment={entry.key} data-assignment-status={entry.status} data-session={entry.sessionId}>
		<div className="cu-cardHead">
			<Chip>{KIND_LABEL[entry.kind]}</Chip>
			<h3 className="cu-cardTitle">{entry.title}</h3>
		</div>
		{entry.ask ? <p>{entry.ask}</p> : null}
		<ul className="cu-facts">
			<li className={entry.overdue ? "cu-late" : undefined}>
				<KeatingGlyph name="calendar" size={13} />
				{entry.overdue ? `${due}. You can still hand it in.` : due}
			</li>
			{entry.notYetOpen && entry.availableFrom !== null ? <li>Opens {new Date(entry.availableFrom).toLocaleString(undefined, { weekday: "long", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" })}</li> : null}
			<li>{entry.status === "feedback_received" ? <KeatingGlyph name="message" size={13} /> : entry.status === "done" ? <KeatingGlyph name="check" size={13} /> : <KeatingGlyph name="checklist" size={13} />}{ASSIGNMENT_STATUS_LABEL[entry.status]}</li>
			{entry.items.total > 0 ? <li>{entry.items.done} of {entry.items.total} {ITEM_NOUN[entry.kind]} done</li> : null}
			{entry.hasDraft ? <li>Draft saved on this device</li> : null}
			{entry.round > 1 ? <li>Round {entry.round}</li> : null}
			{entry.node.estimatedMinutes !== undefined ? <li>About {entry.node.estimatedMinutes} minutes</li> : null}
			{entry.sessionTitle ? <li>From “{entry.sessionTitle}”</li> : null}
		</ul>
		<div className="cu-toolbar">
			<Button variant="primary" onClick={() => onOpen(entry)} aria-label={`${nextStepLabel(entry)}: ${entry.title}`}>
				{nextStepLabel(entry)}<KeatingGlyph name="right" size={15} />
			</Button>
			<PrintAssignmentButton node={entry.node} answers={answers} sessionTitle={entry.sessionTitle} />
		</div>
	</li>;
}

/**
 * Homework outside the chat: open work first (overdue, then by due date,
 * then newest), and handed-in work below while it waits for or holds the
 * tutor's feedback. Each row returns to the task in its session.
 */
export function OpenAssignmentsSection({ open, handedIn = [], now, onOpen, status }: {
	open: readonly AssignmentEntry[];
	handedIn?: readonly AssignmentEntry[];
	now: number;
	onOpen: (entry: AssignmentEntry) => void;
	/** Loading or error text, announced politely. */
	status?: string;
}) {
	return <Card as="section" className="cu-panel" aria-labelledby="coming-up-assignments" data-open-assignments data-glyph-host>
		<h2 id="coming-up-assignments" className="cu-title">Open assignments</h2>
		{open.length ? <>
			<p className="cu-copy">Homework your tutor gave you in a session. Pick it up here, print it to work on paper, and hand it in from the task.</p>
			<ul className="cu-list" aria-label="Open assignments">
				{open.map((entry) => <AssignmentRow key={entry.key} entry={entry} now={now} onOpen={onOpen} />)}
			</ul>
		</> : <p className="cu-copy" data-open-assignments-empty>
			No open assignments. When your tutor sets homework in a session (an assignment, a practice set, a draft or fieldwork), it is listed here so you can come back to it without searching your chats. You can also ask for one: “Give me an assignment on this.”
		</p>}
		{handedIn.length ? <>
			<h3 className="cu-title">Handed in</h3>
			<ul className="cu-list" aria-label="Handed-in assignments">
				{handedIn.slice(0, 6).map((entry) => <AssignmentRow key={entry.key} entry={entry} now={now} onOpen={onOpen} />)}
			</ul>
		</> : null}
		{status ? <p className="cu-copy" role="status" aria-live="polite">{status}</p> : null}
	</Card>;
}
