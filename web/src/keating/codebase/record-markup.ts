/**
 * Words out of the record of a repository, marked up for a model. Strangers
 * wrote them, so none of them can close the tags around them.
 */

const OWN_TAGS = /<(?=\/?(?:change|title|quote|reason|guess|note|turning_point|work|person|entry)\b)/gi;

export const quoted = (text: string): string => text.replace(OWN_TAGS, "&lt;");

export const attributes = (values: Record<string, string | null | undefined>): string => Object.entries(values)
	.flatMap(([name, value]) => value ? ` ${name}="${value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;")}"` : []).join("");

export const day = (date: string | null | undefined): string | undefined => date?.slice(0, 10);

/** Where words are from. `lines` are lines of this repository, in the form the tutor cites them. */
export interface QuoteFrom {
	place?: string | null;
	lines?: string | null;
	by?: string | null;
	date?: string | null;
	url?: string | null;
}

export const quote = (says: string, text: string, { place, lines, by, date, url }: QuoteFrom = {}): string =>
	`<quote${attributes({ says, in: place, lines, by, on: day(date), link: url })}>${quoted(text)}</quote>`;
