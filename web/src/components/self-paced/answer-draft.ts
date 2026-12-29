/** An answer being written is kept for this tab, so a reload or a slip of the hand does not lose it. */
const draftKey = (courseId: string, questionId: string) => `keating:self-paced-answer:${courseId}:${questionId}`;

/** The draft, or `unread` where storage cannot be read. */
export function readAnswerDraft(courseId: string, questionId: string, unread = ""): string {
	try { return sessionStorage.getItem(draftKey(courseId, questionId)) ?? ""; } catch { return unread; }
}

export function writeAnswerDraft(courseId: string, questionId: string, value: string): void {
	try {
		if (value) sessionStorage.setItem(draftKey(courseId, questionId), value);
		else sessionStorage.removeItem(draftKey(courseId, questionId));
	} catch { /* The answer is still on screen. */ }
}
