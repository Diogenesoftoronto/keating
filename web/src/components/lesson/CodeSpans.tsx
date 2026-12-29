const SPAN = /(`[^`\n]+`)/;

/** Wording that may hold code in backticks, as questions about code do. Nothing else in it is markup. */
export function CodeSpans({ text }: { text: string }) {
	if (!text.includes("`")) return <>{text}</>;
	return <>{text.split(SPAN).map((part, index) => SPAN.test(part) ? <code key={index}>{part.slice(1, -1)}</code> : part)}</>;
}

/** The same wording where only plain text fits: a menu option, or a label read aloud. */
export function withoutCodeSpans(text: string): string {
	return text.replace(/`([^`\n]+)`/g, "$1");
}
