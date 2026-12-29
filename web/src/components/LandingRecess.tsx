import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useMotionAllowed } from "../design-system/motion";
import type { PlayableId } from "../keating/arcade/catalog";
import { LandingCards } from "./LandingCards";
import { LANDING_GAMES } from "./landing-games";
import "./landing-recess.css";

const [recess, ...boards] = LANDING_GAMES;

const isDark = () => document.documentElement.classList.contains("dark");
function watchTheme(changed: () => void) {
  const observer = new MutationObserver(changed);
  observer.observe(document.documentElement, { attributeFilter: ["class"] });
  return () => observer.disconnect();
}

/** A silent recording of real play, over a still of it. Nothing of the film is fetched before its first turn. */
function Recording({ game, playing, onEnded }: { game: typeof recess; playing: boolean; onEnded: () => boolean }) {
  const film = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState(false);
  const dark = useSyncExternalStore(watchTheme, isDark, () => false);
  const source = `/landing/games/${game.id}-${dark ? "dark" : "light"}`;

  useEffect(() => {
    const video = film.current;
    if (!video) return;
    if (playing) void video.play().catch(() => { /* The browser will not start it, so the still stays. */ });
    else video.pause();
  }, [playing, source]);

  return <>
    <img src={`${source}.webp`} alt={game.shows} width={840} height={game === recess ? 840 : 900} loading="lazy" decoding="async"/>
    {!failed && <video key={source} ref={film} src={`${source}.webm`} muted playsInline preload="none" aria-hidden="true" tabIndex={-1}
      onError={() => setFailed(true)} onEnded={event => { if (!onEnded()) void event.currentTarget.play(); }}/>}
  </>;
}

/** The games, in recordings of one lesson. One moves at a time: when it ends, the next one on screen has its turn. */
export function LandingRecess() {
  const root = useRef<HTMLElement>(null);
  const motion = useMotionAllowed();
  const [held, setHeld] = useState(false);
  const [onScreen, setOnScreen] = useState<readonly PlayableId[]>([]);
  const [turn, setTurn] = useState<PlayableId>();
  const inView = LANDING_GAMES.map(({ id }) => id).filter(id => onScreen.includes(id));
  const current = turn && inView.includes(turn) ? turn : inView[0];

  useEffect(() => {
    if (!root.current || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(entries => {
      for (const { target, isIntersecting } of entries) {
        const id = (target as HTMLElement).dataset.game as PlayableId;
        setOnScreen(before => isIntersecting ? [...before, id] : before.filter(other => other !== id));
      }
    }, { threshold: .6 });
    for (const screen of root.current.querySelectorAll("[data-game]")) observer.observe(screen);
    return () => observer.disconnect();
  }, []);

  /** Hands the turn on, and says whether another game has it now. */
  function pass() {
    const next = inView[(inView.indexOf(current!) + 1) % inView.length];
    setTurn(next);
    return next !== current;
  }
  const screen = (game: typeof recess) => <div className="lp-game" data-game={game.id} onPointerEnter={() => setTurn(game.id)}>
    <Recording game={game} playing={motion && !held && current === game.id} onEnded={pass}/>
  </div>;

  return <section className="lp-recess" id="recess" ref={root} aria-labelledby="landing-recess-title">
    <div className="lp-recess-flight">
      <div>
        <h2 id="landing-recess-title" data-landing-section="recess">Take a <em>recess.</em></h2>
        <p className="lead">Keating makes four games out of the lesson in your chat. {recess.play}</p>
        <p>These recordings all play one lesson: where a tree’s wood comes from. Open a repository, and the games are made from its code.</p>
        {motion && <button type="button" className="lp-play-toggle" onClick={() => setHeld(!held)}>{held ? "Play the motion" : "Pause the motion"}</button>}
      </div>
      {screen(recess)}
    </div>
    <LandingCards label="Three more games">{boards.map(game => <li key={game.id}>{screen(game)}<h3>{game.name}</h3><p>{game.play}</p></li>)}</LandingCards>
  </section>;
}
