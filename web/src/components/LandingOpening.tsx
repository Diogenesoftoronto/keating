import { useEffect, useRef, useState } from "react";
import { useMotionAllowed } from "../design-system/motion";
import { KeatingGlyph } from "../design-system/glyphs";
import { LANDING_EXAMPLES } from "./landing-examples";
import { LandingInvitation } from "./LandingInvitation";

const beats = ["You ask", "It answers", "You nod", "The next morning"];
const holds = [1500, 2600, 1700, 5600];

export function LandingPlay() {
  const ref = useRef<HTMLDivElement>(null);
  const [selectedBeat, setBeat] = useState<number>();
  const [paused, setPaused] = useState(false);
  const [visible, setVisible] = useState(false);
  const motion = useMotionAllowed();
  const beat = selectedBeat ?? (motion ? 0 : 3);
  const rotating = motion && !paused;

  useEffect(() => {
    if (!motion) setBeat(undefined);
  }, [motion]);

  useEffect(() => {
    if (!ref.current || typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    // A busy page hands over several entries at once. The last one is how things are now.
    const observer = new IntersectionObserver(entries => setVisible(entries.at(-1)!.isIntersecting));
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!rotating || !visible) return;
    const timer = window.setTimeout(() => setBeat((beat + 1) % beats.length), holds[beat]);
    return () => window.clearTimeout(timer);
  }, [beat, rotating, visible]);

  return <div className="lp-play" data-beat={beat} data-rotating={rotating} ref={ref}>
    <p className="lp-sr">You ask for an explanation, nod as you read it, and the next morning you cannot recall where a tree’s wood comes from.</p>
    <div className="lp-stack" aria-hidden="true">
      {LANDING_EXAMPLES.map((example, index) => <article className={`lp-win w${index}`} key={example.id}>
        <header><i/><i/><i/>{index === 0 && <b>Chat demo</b>}</header>
        {index === 0 && <div className="lp-ask"><span>{example.query}</span></div>}
        <div className="lp-wall">{example.paragraphs.map(paragraph => <p key={paragraph}>{paragraph}</p>)}</div>
      </article>)}
      <span className="lp-nod" data-glyph-host><KeatingGlyph name="up" size={14}/>Makes sense, thanks!</span>
      <div className="lp-quiz">
        <b>So where does a tree’s wood come from?</b><div className="lp-ans">uh<i/></div>
      </div>
    </div>
    <div className="lp-beats" role="group" aria-label="The story in four beats">{beats.map((label, i) =>
      <button key={label} type="button" aria-pressed={i === beat} onClick={() => { setBeat(i); setPaused(true); }}>{label}</button>)}</div>
    {motion && <div className="lp-play-footer">
      <button className="lp-play-toggle" type="button" onClick={() => setPaused(!paused)}>
        {rotating ? "Pause story" : "Play story"}
      </button>
    </div>}
  </div>;
}

export function LandingOpening() {
  return <>
    <LandingInvitation />
    <section id="seen-this-before" className="lp-hero" aria-labelledby="landing-story-title">
      <div>
        <h2 id="landing-story-title" data-landing-section="overload">It made sense yesterday.</h2>
        <p className="lead">You understood the chatbot’s answer yesterday. Can you explain it today?</p>
      </div>
      <LandingPlay />
    </section>
  </>;
}
