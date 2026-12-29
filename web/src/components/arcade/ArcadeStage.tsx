import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { KeatingGlyph } from "../../design-system/glyphs";
import { gameInfo } from "../../keating/arcade/catalog";
import type { GameContent } from "../../keating/arcade/content";
import { comboMultiplier, type ArcadeGameId, type GameHud, type GameSummary, type RoundPip } from "../../keating/arcade/session";
import { playCue } from "../../keating/sound/cue";
import { GameText } from "./ArcadeText";
import type { BoardProps } from "./board";
import BookmothBoard from "./bookmoth/BookmothBoard";
import { Effects } from "./effects";
import MisprintBoard from "./misprint/MisprintBoard";
import TraceBoard from "./trace/TraceBoard";
import { Vignette } from "./vignettes";

const BOARDS: Record<ArcadeGameId, (props: BoardProps) => ReactNode> = { trace: TraceBoard, misprint: MisprintBoard, bookmoth: BookmothBoard };
/** What a mistake costs in each game, and how it is drawn. */
const LIVES: Record<ArcadeGameId, { many: string; shape: ReactNode }> = {
  trace: { many: "fuses", shape: <><path d="M1 8h4M15 8h4" /><rect x="5" y="4" width="10" height="8" rx="2" /><path d="M7.5 8h5" /></> },
  misprint: { many: "drops of ink", shape: <path d="M10 1.5c3 4 5 6 5 8.5a5 5 0 0 1-10 0c0-2.5 2-4.5 5-8.5z" /> },
  bookmoth: { many: "pages", shape: <path d="M5 2h7l4 4v9H5zM12 2v4h4" /> },
};
/** The beat of the count back into a game. */
const COUNT_MS = 550;

interface Props {
  game: ArcadeGameId;
  content: GameContent;
  seed: number;
  level: number;
  timed: boolean;
  onTimed(on: boolean): void;
  calm: boolean;
  /** Straight to the count, for a learner who has just asked for another one. */
  again: boolean;
  filled: boolean;
  /** Absent where the thread already fills the window. */
  onFill?: () => void;
  onEnd(summary: GameSummary): void;
  /** Left before the end, with what was answered by then. */
  onLeave(summary: GameSummary | null): void;
}

type Phase = "ready" | "count" | "play" | "paused";

/** Everything round a board: its clock's on and off, the score strip, the cards over it, sparks and speech. */
export function ArcadeStage({ game, content, seed, level, timed, onTimed, calm, again, filled, onFill, onEnd, onLeave }: Props) {
  const info = gameInfo(game), Board = BOARDS[game];
  const [phase, setPhase] = useState<Phase>(again ? "count" : "ready");
  const [count, setCount] = useState(3);
  const [hud, setHud] = useState<GameHud | null>(null);
  const [spoken, setSpoken] = useState({ text: "", turn: 0 });
  const [effects] = useState(() => new Effects());
  const stage = useRef<HTMLElement>(null), board = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null), first = useRef<HTMLButtonElement>(null);
  const standing = useRef<(() => GameSummary) | null>(null);
  const ended = useRef(false);
  const clocked = game !== "bookmoth";

  const running = phase === "play";
  effects.calm = calm || !running;
  useLayoutEffect(() => {
    if (calm || !running) return;
    effects.attach(canvas.current, board.current);
    return () => effects.attach(null, null);
  }, [effects, calm, running]);

  const start = () => { setCount(3); setPhase("count"); };
  const go = () => { playCue(`arcade.${game}.start`); setPhase("play"); };
  const pause = useCallback(() => setPhase(now => now === "play" || now === "count" ? "paused" : now), []);
  const leave = () => onLeave(phase === "ready" ? null : standing.current?.() ?? null);
  const say = useCallback((text: string) => setSpoken(now => ({ text, turn: now.turn + 1 })), []);
  const finish = useCallback((summary: GameSummary) => { if (!ended.current) { ended.current = true; onEnd(summary); } }, [onEnd]);

  // ── the count back in ──
  useEffect(() => {
    if (phase !== "count") return;
    playCue(`arcade.${game}.tick`);
    const timer = setTimeout(() => count > 1 ? setCount(count - 1) : go(), COUNT_MS);
    return () => clearTimeout(timer);
  }, [phase, count]);

  // ── the game stops when nobody is looking at it ──
  useEffect(() => {
    if (phase !== "play" && phase !== "count") return;
    const hidden = () => { if (document.hidden) pause(); };
    // Something opened over the arcade, or the learner went on to the rest of the page.
    const elsewhere = (event: FocusEvent) => { if (!(event.target as Element).closest?.(".arcade")) pause(); };
    window.addEventListener("blur", pause);
    document.addEventListener("visibilitychange", hidden);
    document.addEventListener("focusin", elsewhere);
    return () => {
      window.removeEventListener("blur", pause);
      document.removeEventListener("visibilitychange", hidden);
      document.removeEventListener("focusin", elsewhere);
    };
  }, [phase, pause]);

  // A card takes the focus when it opens; the board takes it back, so no key is lost on a button that has gone.
  useEffect(() => {
    if (phase === "ready" || phase === "paused") first.current?.focus({ preventScroll: true });
    else stage.current?.focus({ preventScroll: true });
  }, [phase, filled]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as Element;
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || (target !== document.body && !stage.current?.contains(target))) return;
      if (event.key !== "Escape" && !(event.key.toLowerCase() === "p" && phase !== "ready")) return;
      event.preventDefault();
      event.stopPropagation();
      if (phase === "ready") leave();
      else if (phase === "paused") start();
      else pause();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  return <section ref={stage} className="arc-stage" data-game={game} data-phase={phase} tabIndex={-1} aria-label={info.name}>
    <Hud game={game} name={info.name} hud={hud}>
      <button type="button" className="arc-icon" aria-label="Pause" disabled={phase !== "play" && phase !== "count"} onClick={pause} data-glyph-host><KeatingGlyph name="pause" size={16} /></button>
      {onFill && <button type="button" className="arc-icon" aria-label={filled ? "Back to the page" : "Fill the window"} aria-pressed={filled} onClick={onFill} data-glyph-host><KeatingGlyph name={filled ? "collapse" : "expand"} size={16} /></button>}
    </Hud>
    <div className="arc-field">
      <div ref={board} className="arc-board" inert={!running} data-covered={!running || undefined}>
        <Board key={`${seed}-${timed}`} content={content} seed={seed} level={level} running={running} timed={timed || !clocked} calm={calm} effects={effects}
          onHud={setHud} onEnd={finish} say={say} standing={standing} />
      </div>
      {running && !calm && <canvas ref={canvas} className="arc-sparks" aria-hidden="true" />}
      {phase === "count" && <div className="arc-cover"><span key={count} className="arc-count" role="status">{count}</span></div>}
      {phase === "ready" && <div className="arc-cover"><div className="arc-card" role="group" aria-labelledby="arc-ready">
        <header className="arc-title">
          <Vignette game={game} />
          <div>
            <h2 id="arc-ready">{info.name}</h2>
            <p className="arc-card-from">On <GameText text={content.title} /></p>
          </div>
        </header>
        <Rules rules={info.rules} />
        {clocked && <ClockSwitch timed={timed} onTimed={onTimed} />}
        <div className="arc-row">
          <button ref={first} type="button" className="arc-key" data-primary onClick={go}>Start</button>
          <button type="button" className="arc-key" onClick={leave}>Back</button>
        </div>
      </div></div>}
      {phase === "paused" && <div className="arc-cover"><div className="arc-card" role="group" aria-labelledby="arc-paused">
        <header className="arc-title">
          <Vignette game={game} />
          <h2 id="arc-paused">Paused</h2>
        </header>
        <Rules rules={info.rules} />
        <div className="arc-row">
          <button ref={first} type="button" className="arc-key" data-primary onClick={start}>Resume</button>
          <button type="button" className="arc-key" onClick={leave}>Leave the game</button>
        </div>
      </div></div>}
    </div>
    <p className="arc-sr" role="status" aria-live="polite">{spoken.text}{spoken.turn % 2 ? " " : ""}</p>
  </section>;
}

function Rules({ rules }: { rules: readonly string[] }) {
  return <ol className="arc-rules">{rules.map(rule => <li key={rule}>{rule}</li>)}</ol>;
}

function ClockSwitch({ timed, onTimed }: { timed: boolean; onTimed(on: boolean): void }) {
  const id = useId();
  return <label className="arc-switch" htmlFor={id}>
    <span><b>Play against the clock</b><small>{timed ? "Quick answers score a little more." : "Take all the time you like. Nothing moves until you do."}</small></span>
    <input id={id} type="checkbox" role="switch" checked={timed} onChange={event => onTimed(event.target.checked)} />
  </label>;
}

const PIP_WORDS: Record<RoundPip, string> = { won: "won", lost: "lost", now: "in play", next: "to come" };

function Hud({ game, name, hud, children }: { game: ArcadeGameId; name: string; hud: GameHud | null; children: ReactNode }) {
  const lives = LIVES[game];
  const [gain, setGain] = useState<{ points: number; at: number } | null>(null);
  const score = hud?.score ?? 0, last = useRef(score);
  useEffect(() => {
    const points = score - last.current;
    last.current = score;
    if (points <= 0) return;
    setGain({ points, at: Date.now() });
    const timer = setTimeout(() => setGain(null), 1400);
    return () => clearTimeout(timer);
  }, [score]);
  const multiplier = comboMultiplier(hud?.combo ?? 0);
  return <header className="arc-hud">
    <div className="arc-hud-side">
      <strong className="arc-hud-name">{name}</strong>
      {hud?.pips && <ol className="arc-pips" aria-label={`Round ${hud.round} of ${hud.rounds}`}>
        {hud.pips.map((pip, index) => <li key={index} data-pip={pip}><span className="arc-sr">{PIP_WORDS[pip]}</span>{(pip === "won" || pip === "lost") && <KeatingGlyph name={pip === "won" ? "check" : "x"} size={9} />}</li>)}
      </ol>}
    </div>
    {hud && <span className="arc-lives" role="img" aria-label={`${hud.lives} of ${hud.maxLives} ${lives.many} left`} data-low={hud.lives <= 1 || undefined}>
      {Array.from({ length: hud.maxLives }, (_, index) => <svg key={index} viewBox="0 0 20 16" data-gone={index >= hud.lives || undefined}>{lives.shape}{index >= hud.lives && <path className="arc-gone" d="M4 14L16 2" />}</svg>)}
    </span>}
    <div className="arc-hud-side arc-hud-side--end">
      {gain && <span key={gain.at} className="arc-gain" aria-hidden="true">+{gain.points}</span>}
      {multiplier > 1 && <span className="arc-combo" aria-label={`Combo of ${hud!.combo}`}>×{multiplier}</span>}
      <output className="arc-score" aria-label="Score">{score.toLocaleString()}</output>
      {children}
    </div>
  </header>;
}
