import { appHref } from "../lib/landing-address";
import { LandingAddress } from "./LandingAddress";
import { paperQuestions } from "./landing-papers";
import "./landing-papers.css";

/** The questions lead into the open index of papers, so they wait until it is published. */
const listed = Object.keys(import.meta.glob("/public/papers/index.json")).length > 0;

export function LandingPapers() {
  return <section className="lp-papers" id="papers" aria-labelledby="papers-title">
    <div>
      <h2 id="papers-title" data-landing-section="papers">Read a paper. <em>Guess first.</em></h2>
      <p className="lead">Give Keating a link. Before you read, it asks what you think they found. Then the paper opens with its sources and figures at hand, and its own words settle every question.</p>
    </div>
    <div className="lp-first-turn"><LandingAddress kind="paper" source="papers" label="Link to a paper, or its DOI" /></div>
    {listed && <div className="lp-paper-questions">
      <h3>Or start from a question.</h3>
      <ul>{paperQuestions.map(({ id, question }) => <li key={id}><a href={appHref(`/papers#${id}`)}>{question}</a></li>)}</ul>
      <p>Each leads to papers that anyone may read and share. <a href={appHref("/papers")}>All the papers</a></p>
    </div>}
  </section>;
}
