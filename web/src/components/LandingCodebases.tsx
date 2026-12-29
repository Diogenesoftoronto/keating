import { lazyChunk } from "../lib/lazy-chunk";
import { CodeSpans } from "./lesson/CodeSpans";
import { LandingAddress } from "./LandingAddress";
import { LandingCards } from "./LandingCards";
import { LandingExample } from "./LandingExample";
import { courseUnits, FLASK } from "./landing-codebase";
import "./landing-codebases.css";

const LandingCodebaseMap = lazyChunk(() => import("./LandingCodebaseMap"));
const github = "https://github.com/pallets/flask";

/** A repository the visitor can try: its map with one question, then what else Keating makes of the same code. */
export function LandingCodebases() {
  return <section className="lp-codebases" id="codebases" aria-labelledby="codebases-title">
    <header>
      <h2 id="codebases-title" data-landing-section="codebases">{FLASK.files} files. <em>Where do you start?</em></h2>
      <p className="lead">Give Keating the address of a public repository and it draws the code for you. This is Flask, a Python library for making websites. Each box is a file or a folder. An arrow means that one needs the other.</p>
    </header>
    <LandingExample className="lp-map-example"><LandingCodebaseMap /></LandingExample>
    <LandingCards label="What else Keating makes of the code">
      <li>
        <ol className="lp-piece lp-units" aria-label="The course for Flask">{courseUnits.map(title => <li key={title}><span><CodeSpans text={title} /></span></li>)}</ol>
        <h3>Then take the course.</h3>
        <p>Seven units on Flask’s code, about two and a half hours. You trace calls, put functions back together and plan a change of your own.</p>
      </li>
      <li>
        <div className="lp-piece lp-change">
          <p><a href={`${github}/pull/5898`}>Pull request #5898</a></p>
          <pre aria-label="One line of Flask before and after the change"><del>code: int = 302</del>{"\n"}<ins>code: int = 303</ins></pre>
          <p className="lp-tutor-question">You changed <code>redirect</code>. Which tests do you run first?</p>
        </div>
        <h3>Or go through one change.</h3>
        <p>Paste a commit or a pull request. Keating takes you through it step by step and asks what it touches.</p>
      </li>
      <li>
        <figure className="lp-piece lp-reason">
          <figcaption><a href={`${github}/pull/3412`}>Add async support</a>, 7 April 2021. What else they considered:</figcaption>
          <blockquote>Another option could be to copy the Quart code into Flask and add an ASGI interface to the Flask-app.</blockquote>
        </figure>
        <h3>And find out why.</h3>
        <p>Keating reads the commits, issues and pull requests: what went wrong, who took it on, and what they decided against.</p>
      </li>
    </LandingCards>
    <div className="lp-first-turn lp-yours" id="your-codebase">
      <h3>Whose code do you have to read?</h3>
      <LandingAddress kind="repository" source="codebases" label="Address of the repository" />
    </div>
    <p className="lp-credit"><a href={github}>Flask</a> is © 2010 Pallets, under the <a href={`${github}/blob/${FLASK.commit}/LICENSE.txt`}>BSD 3-Clause licence</a>, shown as it was at commit {FLASK.commit.slice(0, 7)}. The Pallets project has no part in Keating.</p>
  </section>;
}
