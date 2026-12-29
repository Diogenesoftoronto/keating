import { useEffect, useMemo, useRef, useState } from "react";
import { usePostHog } from "@posthog/react";
import { mentionReader } from "../../../shared/papers/index.js";
import { KeatingGlyph } from "../design-system/glyphs";
import { useMotionAllowed } from "../design-system/motion";
import { useMediaQuery } from "../hooks/use-media-query";
import type { PdfPages } from "../keating/documents/pdf-pages";
import type { SavedPassage } from "../keating/papers/progress";
import { quoteFrom } from "../keating/papers/reading";
import { appHref } from "../lib/landing-address";
import { MarginAnswer, MarginQuestion, useExample } from "./LandingExample";
import { pageAddress, PAPER, PAPER_FILE, type LandingPaper } from "./landing-paper";
import { MentionCard } from "./papers/MentionCard";
import { blockId, PageText } from "./papers/PaperText";
import "./papers/papers.css";

const none: readonly never[] = [];

/** The figures, cut out of the PDF beforehand and handed over the way the reader asks for them. */
const printed = (pictures: LandingPaper["pictures"]): PdfPages => ({
  pageCount: PAPER.pages,
  draw: () => Promise.reject(new Error("The landing page has no PDF.")),
  async drawArea(page, canvas) {
    const { file, width, height } = pictures[page]!;
    const picture = new Image();
    picture.src = file;
    await picture.decode();
    canvas.width = picture.naturalWidth;
    canvas.height = picture.naturalHeight;
    canvas.getContext("2d")!.drawImage(picture, 0, 0);
    return { width, height };
  },
  close() { /* Nothing was opened. */ },
});

/** A page of a real paper in Keating's reader, with two questions that its own words settle. */
export default function LandingPaperReader() {
  const { example: paper, failed } = useExample<LandingPaper>(PAPER_FILE);
  if (paper) return <Reader paper={paper} />;
  return <p className="lp-example-wait" role="status">{failed ? <>The paper did not load. <a href={appHref(PAPER.address)}>Read it in Keating</a></> : "Opening the paper…"}</p>;
}

function Reader({ paper }: { paper: LandingPaper }) {
  const [at, setAt] = useState(0);
  /** The choice that was made, or nothing when they asked to be shown. */
  const [answer, setAnswer] = useState<{ chosen?: string }>();
  const [whole, setWhole] = useState(false);
  const motion = useMotionAllowed();
  const touch = useMediaQuery("(hover: none)");
  const posthog = usePostHog();
  const frame = useRef<HTMLDivElement>(null);
  const page = paper.pages[PAPER.page - 1]!;
  const pdf = useMemo(() => printed(paper.pictures), [paper]);
  const mentions = useMemo(() => mentionReader(paper.pages), [paper]);

  const { id, question, passages: [proof] } = paper.questions[at]!;
  const choices = question.choices!;
  const right = answer?.chosen === question.correctAnswer;
  const marked = useMemo<readonly SavedPassage[]>(() => answer ? [{ quote: quoteFrom(PAPER.key, PAPER.page, paper.section, proof!.quote)!, section: paper.section, kind: "highlight" }] : none, [answer, proof, paper]);

  /** Moves the paper, not the page, so that a place in it stands near the top of what is shown. */
  function show(target: Element | null, behavior: ScrollBehavior = motion ? "smooth" : "auto") {
    const box = frame.current!;
    if (target) box.scrollTo({ top: box.scrollTop + target.getBoundingClientRect().top - box.getBoundingClientRect().top - box.clientHeight * .3, behavior });
  }
  const showPassage = () => show(frame.current!.querySelector("mark[data-highlight]"));
  useEffect(() => { if (answer) showPassage(); }, [answer]);

  // The reader leaves its links to the paragraph that has the focus. Here they are all in reach.
  useEffect(() => { for (const link of frame.current!.querySelectorAll<HTMLElement>("a.pp-mention")) link.tabIndex = 0; }, [marked]);
  // A card belongs to the words it points at, and closes once they move. Here the whole page can move.
  useEffect(() => {
    const moved = () => frame.current?.dispatchEvent(new Event("scroll"));
    window.addEventListener("scroll", moved, { passive: true });
    return () => window.removeEventListener("scroll", moved);
  }, []);

  function settle(chosen?: string) {
    if (chosen) posthog?.capture("landing_paper_answered", { question: id, correct: chosen === question.correctAnswer });
    setAnswer({ chosen });
  }
  function ask(next: number) {
    setAt(next);
    setAnswer(undefined);
    const { quote } = paper.questions[next]!.passages[0]!;
    show(document.getElementById(blockId(PAPER.page, page.blocks.findIndex(block => block.text.includes(quote)))));
  }

  return <>
    <div className="lp-margin">
      {answer ? <MarginAnswer key={id}>
        <p className="lp-tutor-question">{question.prompt}</p>
        <ul className="lp-paper-marks">{choices.filter(choice => choice.id === question.correctAnswer || choice.id === answer.chosen).map(choice => {
          const isRight = choice.id === question.correctAnswer;
          return <li key={choice.id} data-right={isRight || undefined}><KeatingGlyph name={isRight ? "check" : "x"} size={14} label={isRight ? "Right:" : "You said:"} /><span>{choice.label}</span></li>;
        })}</ul>
        <p className="lp-margin-said"><span><b>{right ? "Right." : answer.chosen ? "Not quite." : "Here is the answer."}</b> {question.explanation}</span></p>
        <p>The paper settles it, not the tutor. <button type="button" className="lp-first-link" onClick={showPassage}>Show it on p. {PAPER.page}</button></p>
        {at + 1 < paper.questions.length ? <button type="button" className="k-button k-accent" onClick={() => ask(at + 1)}>Next question<KeatingGlyph name="right" size={15} /></button>
          : <a className="k-button k-accent" href={appHref(PAPER.address)}>Read the paper<KeatingGlyph name="right" size={15} /></a>}
      </MarginAnswer> : <MarginQuestion key={id} question={question.prompt} choices={choices} choose={settle} show={() => settle()}
        hint={at ? "The answer is on this page. Look for it." : `In the paper, ${touch ? "tap" : "point at"} a number like [32] to see its source.`} />}
    </div>
    <div className="lp-paper" data-whole={whole || undefined}>
      <header><b>{PAPER.title}</b><span>p. {PAPER.page} of {PAPER.pages} · {paper.section}</span></header>
      <div ref={frame} className="lp-paper-page" role="region" aria-label={`Page ${PAPER.page} of the paper`} onFocus={event => { if (event.target.matches(":focus-visible")) setWhole(true); }}>
        <div className="pp-text"><PageText page={page} paperKey={PAPER.key} section={paper.section} starts={none} pdf={pdf} mentions={mentions} saved={marked} /></div>
        <MentionCard host={frame} pages={paper.pages} pdf={pdf} open={(to, block) => {
          if (to === PAPER.page) show(document.getElementById(blockId(to, block)));
          else window.location.assign(appHref(pageAddress(to)));
        }} />
      </div>
    </div>
    {!whole && <button type="button" className="lp-first-link lp-example-more" onClick={() => setWhole(true)}>Show the whole page</button>}
  </>;
}
