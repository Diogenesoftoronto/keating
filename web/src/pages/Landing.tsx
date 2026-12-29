import { AppLink } from "../components/AppLink";
import { Nav } from "../components/Nav";
import { Footer } from "../components/Footer";
import { LandingOpening } from "../components/LandingOpening";
import { LandingCodebases } from "../components/LandingCodebases";
import { LandingPapers } from "../components/LandingPapers";
import { LandingStudy } from "../components/LandingStudy";
import { LandingIntro } from "../components/LandingIntro";
import { LandingLesson } from "../components/LandingLesson";
import { LandingLearning } from "../components/LandingLearning";
import { LandingRecess } from "../components/LandingRecess";
import { LandingWalkthroughs } from "../components/LandingWalkthroughs";
import { LandingClosing } from "../components/LandingClosing";
import { KeatingGlyph, type GlyphName } from "../design-system/glyphs";
import { useLandingAnalytics } from "../hooks/useLandingAnalytics";
import { useSeo } from "../hooks/useSeo";
import { DOCUMENTATION_URL } from "../lib/tutorial-links";
import "./public-pages.css";
import "./landing-page.css";

const options: [GlyphName, string, string][] = [
  ["globe", "Where you work", "In the browser, in the terminal, or as an app for Windows, macOS, Linux and Android. The apps are in alpha."],
  ["chip", "Your model", "Use Keating’s hosted teacher, bring a key, or run a model on your own computer."],
  ["folder", "Your records", "Export your sessions and learning records."],
  ["code", "Your copy", "Open source under MPL 2.0. Change the teacher, or host it yourself."],
];

export function Landing() {
  const { root } = useLandingAnalytics();
  useSeo({
    title: "Keating | An AI tutor for topics, codebases and papers",
    description: "An AI tutor that asks before it explains. Start with something you keep looking up, or paste a link to a repository or a paper and learn from the thing itself.",
    canonical: "https://keating.help/",
  });
  return <>
    <Nav publication />
    <div className="retro-layout retro-page landing-page">
      <main className="lp" ref={root}>
        <LandingOpening/><LandingIntro/><LandingCodebases/><LandingPapers/><LandingStudy/><LandingLesson/><LandingLearning/><LandingRecess/>
        <section className="lp-own"><h2 data-landing-section="setup">Make it your own.</h2>
          <div className="lp-tiles">{options.map(([glyph, title, copy]) => <div key={title} data-glyph-host>
            <KeatingGlyph name={glyph} size={22}/><b>{title}</b><p>{copy}</p>
          </div>)}</div>
          <div className="lp-cta"><a href={`${DOCUMENTATION_URL}start-here/`}>Setup guide</a>
            <AppLink to="/download">Get the app</AppLink>
            <a href="https://github.com/Diogenesoftoronto/keating" target="_blank" rel="noreferrer">Explore the source</a></div>
        </section>
        <LandingWalkthroughs/><LandingClosing/>
      </main><Footer/>
    </div>
  </>;
}
