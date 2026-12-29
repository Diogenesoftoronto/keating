import { KeatingGlyph } from "../../design-system/glyphs";
import { CodeSpans } from "../lesson/CodeSpans";
import { ago } from "./labels";

export interface WrittenWordsProps {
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
export function WrittenWords({ text, title, url, date, by, now, open }: WrittenWordsProps) {
	return <figure className="cb-words">
		<blockquote><CodeSpans text={text} /></blockquote>
		<figcaption>{by && <b>{by}</b>}{open ? <button type="button" className="cb-link" onClick={open}>{title}</button> : url ? <a href={url} target="_blank" rel="noreferrer">{title}<KeatingGlyph name="ext" size={11} label="Opens in a new tab" /></a> : <span>{title}</span>}{date && <time dateTime={date} title={new Date(date).toLocaleDateString()}>{ago(date, now)}</time>}</figcaption>
	</figure>;
}
