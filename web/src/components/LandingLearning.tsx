import { useState, type ReactNode } from "react";
import { usePostHog } from "@posthog/react";
import { AppLink as Link } from "./AppLink";
import { Card, DefinitionList, Prose } from "../design-system/kit";
import { KeatingGlyph } from "../design-system/glyphs";
import { KeatingBot } from "./KeatingBot";
import { LandingCards } from "./LandingCards";
import { DOCUMENTATION_URL } from "../lib/tutorial-links";

const cards = [
  ["Where does the carbon in a tree’s wood come from?", "From the carbon dioxide in the air."],
  ["What happens to the oxygen in the water?", "The leaf gives it off into the air."],
  ["What does the light bring?", "Energy. No atoms."],
];
const path = [
  ["Hear what an oscillator does", "Done · 12 min"], ["Shape a sound with filters", "Try this: change the cutoff. Describe what you hear."],
  ["Make it move with envelopes", "Next"], ["Build a patch of your own", "Share it with the room"],
];

function Piece({ id, section, title, detail, children, link }: {
  id: string; section: string; title: string; detail: string; children: ReactNode; link: ReactNode;
}) {
  return <li id={id}>{children}<h3 data-landing-section={section}>{title}</h3><p>{detail}</p>{link}</li>;
}

function ReviewExample() {
  const [index, setIndex] = useState<number>();
  const [revealed, setRevealed] = useState(false);
  function showCard(next?: number) {
    setIndex(next);
    setRevealed(false);
  }
  return <Card className="lp-vig" tone="hard"><p className="lp-vig-name">Review schedule</p>
    {index === undefined ? <>
      <DefinitionList items={[
        { term: "Today", detail: "What a tree is made of · 3 cards" },
        { term: "Thursday", detail: "What light does · 2 cards" },
        { term: "In 6 days", detail: "How roots drink · 1 card" },
      ]}/>
      <button type="button" className="k-button k-primary" onClick={() => showCard(0)}>Review 3 cards</button>
    </> : <div aria-live="polite">
      <Prose><p>{cards[index]![0]}</p>
        {revealed && <p>{cards[index]![1]}</p>}</Prose>
      {revealed ? <button type="button" onClick={() => showCard(index + 1 < cards.length ? index + 1 : undefined)}>
        {index + 1 < cards.length ? "Next card" : "Finish review"}
      </button> : <button type="button" onClick={() => setRevealed(true)}>Show answer</button>}
      <button type="button" onClick={() => showCard()}>Back to schedule</button>
    </div>}
  </Card>;
}

/** The answer to the story at the top: what was understood today is asked for again. */
export function LandingLearning() {
  const posthog = usePostHog();
  return <section className="lp-keeps" id="tomorrow" aria-labelledby="landing-keeps-title">
    <h2 id="landing-keeps-title">Then tomorrow, <em>without the answer.</em></h2>
    <LandingCards label="What Keating keeps for you">
      <Piece id="short-reviews" section="reviews" title="See what stuck."
        detail="Save flashcards from a lesson. Keating brings each one back when it is due."
        link={<Link to="/coming-up" onClick={() => posthog?.capture("landing_cta_clicked", { section: "reviews", action: "open_reviews", destination: "coming_up" })}>See what is coming up<KeatingGlyph name="right" size={16} /></Link>}>
        <ReviewExample/>
      </Piece>
      <Piece id="your-continuity" section="continuity" title="Keep your place."
        detail="An answer given with a hint counts for less than one from memory. You can read your learner profile and edit it."
        link={<a href={`${DOCUMENTATION_URL}learning-with-keating/`} onClick={() => posthog?.capture("landing_cta_clicked", { section: "continuity", action: "setup_guide", destination: "docs" })}>About your learner profile<KeatingGlyph name="ext" size={16} /></a>}>
        <Card className="lp-vig"><p className="lp-vig-name">Learner profile</p><DefinitionList items={[
          { term: "Working toward", detail: "Explain photosynthesis to someone else" }, { term: "From memory", detail: "Where a tree’s carbon comes from" }, { term: "With a hint", detail: "Where the oxygen comes from" },
        ]}/><div className="lp-recall"><KeatingBot state="thinking" size={30} label=""/><Prose>“Let’s follow the oxygen again.”</Prose></div></Card>
      </Piece>
      <Piece id="learn-together" section="courses" title="Take a friend along."
        detail="Build a course with Keating and invite others to read, try and discuss each lesson."
        link={<div className="lp-keeps-links"><Link to="/chat?courseMode=create" onClick={() => { posthog?.capture("start_session_clicked", { source: "landing_courses", intent: "create_course" }); posthog?.capture("landing_cta_clicked", { section: "courses", action: "create_course", destination: "chat" }); }}>Build a course<KeatingGlyph name="right" size={16} /></Link><Link to="/courses" onClick={() => posthog?.capture("landing_cta_clicked", { section: "courses", action: "open_courses", destination: "courses" })}>Open your courses<KeatingGlyph name="right" size={16} /></Link></div>}>
        <Card className="lp-vig"><p className="lp-vig-name">Make your first synth patch</p><ol className="lp-path">{path.map(([lesson, note]) => <li key={lesson}><span><b>{lesson}</b><small>{note}</small></span></li>)}</ol></Card>
      </Piece>
    </LandingCards>
  </section>;
}
