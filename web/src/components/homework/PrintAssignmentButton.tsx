import { Button, IconButton, Menu, Sheet } from "../../design-system/kit";
import { SaveTaskToCourse } from "../courses/SaveTaskToCourse";
import { useId, useState } from "react";
import type { UiTaskNode } from "@keating/learner-contracts";
import { css } from "../../../styled-system/css";
import { downloadTextFile } from "../../lib/browser-download";
import { assignmentFileName, buildAssignmentMarkdown, buildAssignmentPrintHtml, type AssignmentAnswers } from "../../keating/homework/print-assignment";
import { printHtmlDocument } from "./print-frame";

const group = css({ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "0.5rem", minWidth: 0 });

function hasAnswers(answers: AssignmentAnswers | undefined): boolean {
	return !!answers && (!!answers.submission?.trim() || Object.values(answers.notes ?? {}).some((note) => note.trim()));
}

/**
 * Print a task for pen-and-paper work, or save it as Markdown. When the
 * learner has already written something, both a blank copy and a copy with
 * their answers are offered.
 */
export function PrintAssignmentButton({ node, answers, sessionTitle, menu = false, print = printHtmlDocument }: {
	node: UiTaskNode;
	answers?: AssignmentAnswers;
	sessionTitle?: string;
	menu?: boolean;
	/** Injectable for tests. */
	print?: (html: string) => Promise<void>;
}) {
	const statusId = useId();
	const [status, setStatus] = useState("");
	const [courseOpen, setCourseOpen] = useState(false);
	const written = hasAnswers(answers);
	const run = (mode: "blank" | "answers") => {
		setStatus("");
		void print(buildAssignmentPrintHtml(node, { mode, answers, sessionTitle }))
			.catch((cause) => setStatus(cause instanceof Error ? cause.message : "Printing is not available here. Try Download as Markdown."));
	};
	const download = () => {
		try {
			downloadTextFile(assignmentFileName(node, "md"), buildAssignmentMarkdown(node, { mode: written ? "answers" : "blank", answers, sessionTitle }), "text/markdown;charset=utf-8");
			setStatus("Saved as Markdown.");
		} catch {
			setStatus("Could not save the file. Try again.");
		}
	};
	if (menu) return <>
		<Menu label="Assignment actions" trigger={<IconButton glyph="more" label="More assignment actions"/>} items={[
			{id:"print",label:written ? "Print blank" : "Print",glyph:"print",onSelect:()=>run("blank")},
			...(written ? [{id:"answers",label:"Print with my answers",onSelect:()=>run("answers")}] : []),
			{id:"markdown",label:"Download as Markdown",glyph:"export",onSelect:download},
			{id:"course",label:"Save to course",glyph:"book",onSelect:()=>setCourseOpen(true)}
		]}/>
		<Sheet title="Save to course" open={courseOpen} onClose={()=>setCourseOpen(false)}><SaveTaskToCourse task={node}/></Sheet>
		<span role="status">{status}</span>
	</>;
	return <div className={group} role="group" aria-label={`Print or save ${node.title}`} aria-describedby={status ? statusId : undefined} data-print-assignment={node.id}>
		<Button glyph="print" onClick={() => run("blank")}>{written ? "Print blank" : "Print"}</Button>
		{written ? <Button glyph="print" onClick={() => run("answers")}>Print with my answers</Button> : null}
		<Button glyph="export" onClick={download}>Download as Markdown</Button>
		<span id={statusId} role="status" aria-live="polite" className={css({ fontSize: "0.5769rem", color: "var(--muted-foreground)" })}>{status}</span>
	</div>;
}
