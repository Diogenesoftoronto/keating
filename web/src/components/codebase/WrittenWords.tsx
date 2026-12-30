import type { ReactNode } from "react";
import { asShown, type CutEnds } from "../../../../shared/codebase/index.js";
import { KeatingGlyph } from "../../design-system/glyphs";
import { ago } from "./labels";

/**
 * Code, strong and emphasised words, links and pictures, as people write them in
 * messages and documents. Emphasis has to begin like a word and stand by itself:
 * `src/**` and `a * b` are not meant that way.
 */
const MARKS = /(`+)(.+?)\1|\*\*(?=[\p{L}\p{N}"'“‘`[(])(.+?)(?<=\S)\*\*|(?<![\p{L}\p{N}*])\*(?=[\p{L}\p{N}"'“‘`[(])([^*]+)(?<=\S)\*(?![\p{L}\p{N}*])|(?<![\p{L}\p{N}_])_(?=[\p{L}\p{N}"'“‘`[(])([^_]+)(?<=\S)_(?![\p{L}\p{N}_])|!?\[([^\]]*)\]\([^()\s]*\)/u;

/** Lines someone broke to fit a terminal, joined again. A paragraph, a list item and an indented line keep their own. */
export function flowing(text: string): string {
	return text.replace(/\r\n?/g, "\n").replace(/(?<=\S)[ \t]*\n(?!\s|[-*+•] |\d+[.)] |#{1,6} |>|$)/g, " ");
}

/**
 * What a stranger wrote, with the marks of Markdown shown as what they mean.
 * Nothing else in it is markup: a link is only its words, and a picture its description.
 */
export function Written({ text }: { text: string }): ReactNode {
	const found = MARKS.exec(text);
	if (!found) return text;
	const [whole, , code, strong, starred, underlined, link] = found;
	const emphasis = starred ?? underlined;
	return <>
		{text.slice(0, found.index)}
		{code !== undefined ? <code>{code}</code> : strong !== undefined ? <strong><Written text={strong} /></strong> : emphasis !== undefined ? <em><Written text={emphasis} /></em> : <Written text={link!} />}
		<Written text={text.slice(found.index + whole.length)} />
	</>;
}

export interface WrittenWordsProps extends CutEnds {
	text: string;
	/** Title of what they were written in. */
	title: string;
	url: string | null;
	/** ISO-8601. */
	date: string | null;
	by?: string;
	now?: number;
	/** Opens the document they stand in, when this repository holds it. */
	open?: () => void;
}

/** Words someone wrote about this code, and where they stand. A stranger wrote them, so they are only ever shown as text. */
export function WrittenWords({ text, title, url, date, by, now, open, ...cuts }: WrittenWordsProps) {
	return <figure className="cb-words">
		<blockquote><Written text={flowing(asShown({ text, ...cuts }))} /></blockquote>
		<figcaption>{by && <b>{by}</b>}{open ? <button type="button" className="cb-link" onClick={open}>{title}</button> : url ? <a href={url} target="_blank" rel="noreferrer">{title}<KeatingGlyph name="ext" size={11} label="Opens in a new tab" /></a> : <span>{title}</span>}{date && <time dateTime={date} title={new Date(date).toLocaleDateString()}>{ago(date, now)}</time>}</figcaption>
	</figure>;
}
