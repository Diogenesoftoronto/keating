import type { PaperGroup } from "../../../shared/papers/index.js";
import { KeatingGlyph } from "../design-system/glyphs";
import { appHref } from "../lib/landing-address";
import { lazyChunk } from "../lib/lazy-chunk";
import { LandingAddress } from "./LandingAddress";
import { LandingCards } from "./LandingCards";
import { LandingExample } from "./LandingExample";
import { PAPER, paperWithCode, paperWords, saidBack } from "./landing-paper";
import "./landing-papers.css";

const LandingPaperReader = lazyChunk(() => import("./LandingPaperReader"));

/** The questions that the open index sorts its papers by, from the published index itself. */
const [groups = []] = Object.values(import.meta.glob<PaperGroup[]>("/public/papers/index.json", { import: "groups", eager: true }));
const listed = groups.reduce((sum, group) => sum + group.papers.length, 0);

/** A paper the visitor can try: one page with questions it settles, then what else Keating does with papers. */
export function LandingPapers() {
  return <section className="lp-papers" id="papers" aria-labelledby="papers-title">
    <header>
      <h2 id="papers-title" data-landing-section="papers">{PAPER.pages} pages. <em>How do they know?</em></h2>
      <p className="lead">Give Keating a link to a paper and it lays the paper out for you to read. This one reports footprints on an English beach, up to a million years old. Guess first. The paper’s own words decide.</p>
    </header>
    <LandingExample className="lp-paper-example"><LandingPaperReader /></LandingExample>
    <LandingCards label="What else Keating does with a paper">
      <li>
        <dl className="lp-piece lp-paper-words">{paperWords.map(({ term, meaning, page }) => <div key={term}><dt>{term} <small>p. {page}</small></dt><dd>{meaning}</dd></div>)}</dl>
        <h3>Get the hard words first.</h3>
        <p>Papers in our index come with their words explained, who wrote them and why, and what to know before you start.</p>
      </li>
      <li>
        <div className="lp-piece lp-paper-note">
          <blockquote>{saidBack.passage}</blockquote>
          <p><KeatingGlyph name="pen" size={14} label="In your own words:" /><span>{saidBack.words}</span></p>
        </div>
        <h3>Say it in your own words.</h3>
        <p>Mark a passage and say what it means, or say that you are lost. Your notes stay with the paper, on your device.</p>
      </li>
      <li>
        <dl className="lp-piece lp-paper-code">
          <div><dt>Paper, {paperWithCode.year}</dt><dd><a href={appHref(paperWithCode.address)}>{paperWithCode.title}</a></dd></div>
          <div><dt>Its code</dt><dd><a href={appHref(paperWithCode.codeAddress)}><code>{paperWithCode.code}</code></a></dd></div>
          <div><dt>What the code rests on</dt><dd>That paper, named in <a href={appHref(`${paperWithCode.codeAddress}/blob/${paperWithCode.commit}/${paperWithCode.named.path}#L${paperWithCode.named.line}`)}><code>{paperWithCode.named.path}:{paperWithCode.named.line}</code></a></dd></div>
        </dl>
        <h3>Then open its code.</h3>
        <p>Keating links a paper to its code. In a codebase it finds the papers that the files name, and opens those too.</p>
      </li>
    </LandingCards>
    {listed > 0 && <div className="lp-paper-questions">
      <h3>Or start from a question.</h3>
      <ul>{groups.map(({ id, question, papers }) => <li key={id}><a href={appHref(`/papers#${id}`)}><span>{question}</span><small>{papers.length} papers</small></a></li>)}</ul>
      <p>{listed} papers that anyone may read and share, each with questions that its own words settle. <a href={appHref("/papers")}>Open the index</a></p>
      <p>Paste a paper’s text and say what you want to be able to do. Keating drafts a short course, and you decide what stays in it. <a href={appHref("/learn")}>Plan a course</a></p>
    </div>}
    <div className="lp-first-turn lp-yours" id="your-paper">
      <h3>Which paper do you have to read?</h3>
      <LandingAddress kind="paper" source="papers" label="Link to the paper, or its DOI" />
    </div>
    <p className="lp-credit"><a href={PAPER.source}>{PAPER.title}</a>, {PAPER.authors}, {PAPER.venue}, {PAPER.year}, under <a href={PAPER.licence.url}>{PAPER.licence.name}</a>. The text is laid out by Keating’s reader, and the figures are cut from the PDF. The authors have no part in Keating.</p>
  </section>;
}
