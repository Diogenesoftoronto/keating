import { Fragment, type ReactNode } from "react";

/** Where a long name may break: after a slash, an underscore or a stop that starts no file extension, and before a capital in the middle of it. */
const SEAMS = /(?<=[/_])(?=[\p{L}_])|(?<=\.)(?=[\p{L}_])(?!\p{Ll}{1,4}(?![\p{L}\d_(.]))|(?<=[\p{Ll}\d])(?=\p{Lu})/u;

/** Code whose longest names break between their words, so a narrow card never cuts one at a random letter. */
export function breakable(code: string): ReactNode {
	return code.split(/(\S{10,})/).map((part, index) => index % 2 === 0 ? part
		: part.split(SEAMS).map((word, at) => <Fragment key={`${index}.${at}`}>{at > 0 && <wbr />}{word}</Fragment>));
}

/** Markdown's `code`, for text that has to fit a small space. */
export function InlineCode({ children }: { children?: ReactNode }) {
	return <code>{typeof children === "string" ? breakable(children) : children}</code>;
}
