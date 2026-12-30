import { memo } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import rehypeKatex from "rehype-katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { InlineCode } from "../lesson/InlineCode";
import { normalizeLatexDelimiters } from "../MarkdownBlock";
import "./card-text.css";

const line: Components["p"] = ({ children }) => <span className="card-line">{children}</span>;
/** A card is one large button, so nothing written on it can be pressed by itself. */
const components: Components = {
	a: ({ children }) => <>{children}</>,
	img: ({ alt }) => <>{alt}</>,
	p: line, h1: line, h2: line, h3: line, h4: line, h5: line, h6: line,
	// A card has room for most names, and those read best in one piece.
	code: ({ children }) => <InlineCode from={16}>{children}</InlineCode>,
};

/** Plain text as Markdown: every mark in it stands for itself, and only its maths is typeset. */
const literal = (text: string) => text.split(/(\\\([\s\S]+?\\\)|\\\[[\s\S]+?\\\])/)
	.map((part, index) => index % 2 ? part : part.replace(/[!-/:-@[-`{-~]/g, "\\$&")).join("");

/** What a card says, as it was written: Markdown, or `plain` text, with maths, and code that keeps its lines. */
export const CardText = memo(function CardText({ text, plain = false }: { text: string; plain?: boolean }) {
	return <span className="card-text">
		<ReactMarkdown remarkPlugins={[remarkGfm, remarkMath]} rehypePlugins={[rehypeKatex]} components={components}>
			{normalizeLatexDelimiters(plain ? literal(text) : text)}
		</ReactMarkdown>
	</span>;
});
