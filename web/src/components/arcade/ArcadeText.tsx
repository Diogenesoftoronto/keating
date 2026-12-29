import { Fragment, createContext, memo, useContext, type ReactNode } from "react";
import type { Element, Root } from "hast";
import ReactMarkdown, { type Components } from "react-markdown";
import rehypeKatex from "rehype-katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { GAP, proofMarks } from "../../keating/arcade/marks";
import { InlineCode, breakable } from "../lesson/InlineCode";
import { normalizeLatexDelimiters } from "../MarkdownBlock";
import { RecessInlineMarkdown } from "../recess/RecessLessonMarkdown";

/** Lesson text on a board: Markdown and maths on one line, or code as it stands. */
export const GameText = memo(function GameText({ text, format }: { text: string; format?: "markdown" | "code" }) {
  return format === "code" ? <code className="arc-code">{breakable(text)}</code> : <RecessInlineMarkdown text={text} />;
});

/** Markdown drops the spaces at the ends of a fragment, and between two marks they are the only gap there is. */
function Piece({ text }: { text: string }) {
  const core = text.trim();
  if (!core) return <>{text}</>;
  return <>{/^\s/.test(text) ? " " : ""}<GameText text={core} />{/\s$/.test(text) ? " " : ""}</>;
}

/** A printed line with a proofreader's marks on it: the wrong words struck out and the right ones written in. */
export const MarkedText = memo(function MarkedText({ printed, right, format }: { printed: string; right: string; format?: "markdown" | "code" }) {
  if (format === "code") return <><del className="arc-cut arc-code">{breakable(printed)}</del> <ins className="arc-add arc-code">{breakable(right)}</ins></>;
  return <>{proofMarks(printed, right).map((mark, index) => mark.same !== undefined ? <Piece key={index} text={mark.same} /> : <Fragment key={index}>
    {mark.cut && <del className="arc-cut"><Piece text={mark.cut} /></del>}
    {mark.cut && mark.add ? " " : ""}
    {mark.add && <ins className="arc-add"><Piece text={mark.add} /></ins>}
  </Fragment>)}</>;
});

/** Turns `____` into a `mark` element, which Markdown never makes by itself. */
function cutHoles() {
  return (root: Root) => {
    const cut = (node: Root | Element) => {
      node.children = node.children.flatMap((child): typeof node.children => {
        if (child.type === "element") { cut(child); return [child]; }
        if (child.type !== "text" || !child.value.includes(GAP)) return [child];
        return child.value.split(GAP).flatMap((value, index): Element["children"] => [
          ...(index ? [{ type: "element" as const, tagName: "mark", properties: {}, children: [] }] : []), ...(value ? [{ type: "text" as const, value }] : []),
        ]);
      });
    };
    cut(root);
  };
}

const Hole = createContext<ReactNode>(null);
const holeComponents: Components = {
  p: ({ children }) => <span className="recess-md-line">{children}</span>,
  a: ({ children }) => <>{children}</>, img: ({ alt }) => <>{alt}</>,
  code: ({ children }) => <InlineCode>{children}</InlineCode>,
  mark: function HoleHere() { return <>{useContext(Hole)}</>; },
};
const Holed = memo(function Holed({ text }: { text: string }) {
  return <ReactMarkdown skipHtml remarkPlugins={[remarkGfm, remarkMath]} rehypePlugins={[cutHoles, rehypeKatex]} components={holeComponents}>
    {normalizeLatexDelimiters(text)}
  </ReactMarkdown>;
});

/** A line with `hole` drawn where its words are missing, or after it when it is a question with nothing cut out. */
export function GapText({ text, hole }: { text: string; hole: ReactNode }) {
  return <Hole.Provider value={hole}><Holed text={text.includes(GAP) ? text : `${text} ${GAP}`} /></Hole.Provider>;
}
