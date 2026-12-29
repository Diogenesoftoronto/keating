import { KeatingGlyph } from "../design-system/glyphs";
import { walkthroughs, availableWalkthroughs } from "./landing-walkthroughs";

const paths = Object.keys(import.meta.glob("/public/landing/walkthroughs/**/*")).map(path => path.slice("/public".length));
const clips = availableWalkthroughs(walkthroughs, new Set(paths));

/** The recordings are on the pages these pictures lead to, with every step written out. */
export function LandingWalkthroughs() {
  if (!clips.length) return null;
  return <section className="lp-watch" id="watch-it-work" aria-labelledby="walkthroughs-title">
    <h2 id="walkthroughs-title" data-landing-section="walkthroughs">A minute each.</h2>
    <ul className="lp-clips" id="landing-walkthroughs">{clips.map(clip => <li key={clip.guide}>
      <a href={clip.guide} data-glyph-host>
        <span className="lp-clip-picture"><img src={clip.poster} alt="" loading="lazy" decoding="async" width={1280} height={800} /><span><KeatingGlyph name="play" size={13} />{clip.duration}</span></span>
        <b>{clip.title}</b>
      </a>
      <p>{clip.description}</p>
    </li>)}</ul>
  </section>;
}
