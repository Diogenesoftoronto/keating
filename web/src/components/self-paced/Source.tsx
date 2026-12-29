import { Fragment } from "react";
import { Link } from "@tanstack/react-router";
import { languageOfPath, type Citation } from "../../../../shared/codebase/index.js";
import { Prose } from "../../design-system/kit";
import { linesParam } from "../../keating/codebase/address";
import type { ActivityMaterial, CourseSource, Passage } from "../../keating/self-paced/contract";
import { splitSource } from "../../keating/codebase/text";
import { blocksOf } from "../../keating/self-paced/explanation";
import { CodeExcerpt } from "../codebase/code-text";
import { CodeSpans } from "../lesson/CodeSpans";
import { MarkdownBlock } from "../MarkdownBlock";

/** The way to lines of a repository, in the place where its code is learned. */
export function LinesLink({ source, at }: { source: CourseSource; at: Citation }) {
	return <Link className="cb-link" to="/code/$" params={{ _splat: source.repository!.address }} search={{ view: "files", path: at.path, lines: linesParam(at) }}>{at.path}:{linesParam(at)}</Link>;
}

const Lines = ({ text, at }: { text: string; at: Citation }) => <CodeExcerpt text={text} path={at.path} language={languageOfPath(at.path)} startLine={at.startLine} label={`Code from ${at.path}`} />;

/** Places in the source, to be read there. Strangers wrote them, so they are shown as they stand and mean nothing to the page. */
export function Passages({ passages, source }: { passages: readonly Passage[]; source: CourseSource }) {
	if (!passages.length) return null;
	return <details className="sp-passages"><summary>Read it in the source</summary>
		{passages.map(({ id, place, text, lines }) => <figure key={id}>
			<figcaption><CodeSpans text={place} />{lines && <> · <LinesLink source={source} at={lines} /></>}</figcaption>
			{lines ? <Lines text={text} at={lines} /> : <blockquote>{text}</blockquote>}
		</figure>)}
	</details>;
}

/** The passages that something points at, in the order of its marks. */
export const pointedAt = (marks: readonly string[] | undefined, { passages = [] }: Pick<ActivityMaterial, "passages">): Passage[] =>
	(marks ?? []).flatMap((mark) => passages.find(({ id }) => id === mark) ?? []);

/** What a model wrote about the source. Code that it copied from a repository says where from; code it made up says so. */
export function Explanation({ material, source }: { material: ActivityMaterial; source: CourseSource }) {
	const { explanation, origins, from } = material;
	const blocks = origins ? blocksOf(explanation) : [{ markdown: explanation }];
	const origin = (at: number) => blocks[at]!.code === undefined ? undefined : origins?.[blocks.slice(0, at).filter(({ code }) => code !== undefined).length];
	return <>
		<div className="self-paced__material">{blocks.map(({ markdown, code = "" }, at) => {
			const copied = origin(at);
			const isWhole = copied && splitSource(code).length === copied.endLine - copied.startLine + 1;
			return <Fragment key={at}>{isWhole ? <Lines text={code} at={copied} /> : <Prose><MarkdownBlock content={markdown} /></Prose>}{copied !== undefined && <p className="sp-origin">{copied ? <>From <LinesLink source={source} at={copied} /></> : "An example of Keating's own. It is not in the repository."}</p>}</Fragment>;
		})}</div>
		<Passages passages={pointedAt(from, material)} source={source} />
	</>;
}
