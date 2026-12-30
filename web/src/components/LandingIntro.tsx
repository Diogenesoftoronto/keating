import { useRef, useState } from "react";
import { KeatingGlyph } from "../design-system/glyphs";
import { ShaderSurface } from "../design-system/shaders";
import { FrustrationClip } from "./FrustrationClip";
import { KeatingBot } from "./KeatingBot";
import { LandingVideo, type LandingVideoHandle } from "./LandingVideo";

/** What goes wrong with a chatbot, and what came of it. The film opens below the two. */
export function LandingIntro() {
  const film = useRef<LandingVideoHandle>(null);
  const [watching, setWatching] = useState(false);

  const toggleFilm = () => {
    setWatching(!watching);
    if (watching) film.current?.pause();
    else film.current?.play();
  };

  return <section className="lp-intro" aria-labelledby="landing-frustration-title">
    <div className="lp-half">
      <FrustrationClip />
      <h2 id="landing-frustration-title" data-landing-section="frustration">You asked to learn.<br/>You got more to read.</h2>
    </div>
    <div className="lp-half">
      {!watching && <ShaderSurface effect="field"/>}
      <KeatingBot variant="body" state="waving" size={120} label="" animated />
      <h2 id="landing-intro-title" data-landing-section="film">so we made keating</h2>
      <button type="button" className="k-button k-outline" onClick={toggleFilm} aria-expanded={watching}>
        {watching ? <><KeatingGlyph name="x" size={16} />Close film</> : <><KeatingGlyph name="play" size={16} />Watch the film <span>1:10</span></>}
      </button>
    </div>
    <LandingVideo ref={film} hidden={!watching} title="Keating launch film" hasAudio durationLabel="1:10"
      mp4="/tapes/keating-4-launch.mp4?v=bf5957f16e1c" poster="/tapes/posters/keating-4-launch.jpg"
      captions="/tapes/captions/keating-4-launch.vtt" />
  </section>;
}
