import { Fragment } from "react";

const SPAN = /(`[^`\n]+`)/;
/** A name no longer than this fits on a line of any column, and is read best in one piece. */
const SHORT = 16;
/** Where a longer one may go on to the next line: after a slash, an underscore or a dot, and before a capital inside it. The ending of a file's name stays with the name. */
const SEAM = /(?<=[^./]\/)|(?<=[\p{L}\d]_+)(?=[\p{L}\d])|(?<=[\p{L}\d]\.)(?=[\p{L}\d])(?![\p{L}\d]{1,4}$)|(?<=[\p{Ll}\d])(?=\p{Lu})|(?<=\p{Lu})(?=\p{Lu}\p{Ll})/u;

function Code({ text }: { text: string }) {
	return <code>{text.length > SHORT ? text.split(SEAM).map((part, index) => <Fragment key={index}>{index > 0 && <wbr />}{part}</Fragment>) : text}</code>;
}

/** Wording that may hold code in backticks, as questions about code do. Nothing else in it is markup. */
export function CodeSpans({ text }: { text: string }) {
	if (!text.includes("`")) return <>{text}</>;
	return <>{text.split(SPAN).map((part, index) => SPAN.test(part) ? <Code key={index} text={part.slice(1, -1)} /> : part)}</>;
}

/** The same wording where only plain text fits: a menu option, or a label read aloud. */
export function withoutCodeSpans(text: string): string {
	return text.replace(/`([^`\n]+)`/g, "$1");
}
