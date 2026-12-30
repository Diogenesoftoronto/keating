import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { KeatingGlyph } from "../../../design-system/glyphs";
import {
  MOTH_CHARGE, TOOL_COST, bookmothHud, bookmothSummary, createBookmoth, mothPlay, mothSure, mothTool, toolReady,
  type Bite, type BookmothState, type MothTool, type Slip,
} from "../../../keating/arcade/bookmoth";
import { GAP } from "../../../keating/arcade/marks";
import { textKey } from "../../../keating/arcade/content";
import { recessPlainText } from "../../../keating/habits/recess-lesson";
import { playCue } from "../../../keating/sound/cue";
import { GameText, GapText } from "../ArcadeText";
import { plainKey, type BoardProps } from "../board";
import { GameArt } from "../GameArt";
import { useRules } from "../use-rules";
import { Moth, type MothPose } from "./Moth";
import "./bookmoth.css";

const FLY_MS = 230, POSE_MS = 640, MENDED_MS = 1100;
const END_MS = 1500;
const MOODS = ["Nibbling", "Hungry", "Frantic"];
const TOOLS: readonly { id: MothTool; name: string; does: string; glyph: "bulb" | "feather" | "bookmark"; key: string }[] = [
  { id: "lamp", name: "Lamp", does: "burns two slips that fit nowhere", glyph: "bulb", key: "7" },
  { id: "smoke", name: "Smoke", does: "holds every bite back a turn", glyph: "feather", key: "8" },
  { id: "tape", name: "Tape", does: "mends two pages", glyph: "bookmark", key: "9" },
];

/** A line that has just been mended or eaten: it stays up long enough to read with its words in. */
interface Settled { bite: Bite; eaten: boolean }
const letter = (index: number) => String.fromCharCode(65 + index);
const urgent = (bites: readonly Bite[]) => [...bites].sort((a, b) => a.lands - b.lands || b.size - a.size)[0]?.key ?? null;
const tableAloud = (state: BookmothState) => state.bites.map((bite, index) =>
  `${letter(index)}: ${recessPlainText(bite.card.cue.replace(GAP, "blank"))}, lands in ${plural(bite.lands, "turn")}.`).join(" ");
const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;

export default function BookmothBoard({ content, seed, level, running, calm, effects, onHud, onEnd, say, standing }: BoardProps) {
  const night = useRef<HTMLDivElement>(null);
  const slips = useRef(new Map<number, HTMLButtonElement>()), holes = useRef(new Map<number, HTMLSpanElement>()), strips = useRef(new Map<number, HTMLElement>());
  /** The rules keep no clock, so the board counts the play time. */
  const played = useRef(0);
  const flying = useRef<Animation | null>(null);
  const [marked, setMarked] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const [settled, setSettled] = useState<readonly Settled[]>([]);
  const [pose, setPose] = useState<MothPose>("flutter");
  const [used, setUsed] = useState<{ tool: MothTool; count: number }>();
  const [news, setNews] = useState<ReactNode>(null);

  const rules = useRules<BookmothState>({ create: () => createBookmoth(content, { seed, level }), paint: (_, ms) => { played.current += ms; }, onEvents, running });
  const { state, act } = rules;
  const target = state.bites.some(bite => bite.key === marked) ? marked : urgent(state.bites);
  const summary = (quit?: boolean) => bookmothSummary(rules.live.current, played.current, quit);

  // A slip already in the air still belongs to this turn when play resumes.
  useEffect(() => {
    const flight = flying.current;
    if (!flight) return;
    if (!running) flight.pause();
    else if (calm) flight.finish();
    else flight.play();
  }, [running, calm]);
  useEffect(() => { standing.current = () => summary(true); });
  useEffect(() => { onHud(bookmothHud(state)); }, [state, onHud]);
  useEffect(() => {
    if (!running || state.phase !== "done") return;
    const timer = setTimeout(() => onEnd(summary()), END_MS);
    return () => clearTimeout(timer);
  }, [running, state.phase]);
  // A pose is a moment: the moth goes back to fluttering, except when it is dazed until the next slip.
  useEffect(() => {
    if (!running || pose === "flutter" || pose === "daze" || state.phase === "done") return;
    const timer = setTimeout(() => setPose("flutter"), POSE_MS);
    return () => clearTimeout(timer);
  }, [running, pose, state.turn]);
  // A mended line leaves by itself. An eaten one stays until the next slip is played, because its words are news.
  useEffect(() => {
    if (!running || !settled.some(item => !item.eaten)) return;
    const timer = setTimeout(() => setSettled(items => items.filter(item => item.eaten)), MENDED_MS);
    return () => clearTimeout(timer);
  }, [running, settled]);

  function onEvents(now: BookmothState) {
    const gone: Settled[] = [], lines: ReactNode[] = [], words: string[] = [];
    let next: MothPose = "flutter";
    const moth = night.current?.querySelector(".moth-body") ?? null;
    const landed = now.events.find(event => event.type === "land");
    const dazed = now.events.some(event => event.type === "daze");
    for (const event of now.events) switch (event.type) {
      case "mend": {
        const strip = strips.current.get(event.bite.key);
        playCue("arcade.bookmoth.correct", { pitch: Math.min(12, Math.max(0, event.combo - 1)) });
        if (!dazed && !landed && now.phase === "play") {
          if (event.sure) playCue("arcade.bookmoth.streak");
          else if (event.combo >= 3) playCue("arcade.bookmoth.combo", { pitch: Math.min(12, event.combo - 1) });
        }
        gone.push({ bite: event.bite, eaten: false });
        next = "recoil";
        if (moth) effects.burst(moth, "dust", 8 + event.dust * 4 + Math.min(6, event.combo) * 3);
        if (strip) effects.pop(strip, `+${event.points}`);
        lines.push(<span key="mend">Mended. The moth drops <b>{event.dust} dust</b>{event.sure ? ", twice as much because you were sure" : ""}.</span>);
        words.push(`Mended: ${recessPlainText(event.slip.text)}. The moth drops ${event.dust} dust, ${now.dust} left.`);
        break;
      }
      case "chew": {
        if (!landed) playCue("arcade.bookmoth.wrong", { intensity: 0.7 });
        const eaten = now.events.some(other => other.type === "land" && other.bite.key === event.bite);
        next = "swoop";
        // When the turn it cost was the last one, what comes next says so.
        const cost = [!eaten && "That hole is a turn nearer.", event.sure && "Being sure cost a page."].filter(Boolean).join(" ");
        lines.push(<span key="chew">Not <em><GameText text={event.slip.text} format={event.slip.format} /></em>. {cost}</span>);
        words.push(`Not ${recessPlainText(event.slip.text)}. ${cost}`);
        break;
      }
      case "land": {
        if (event === landed) {
          playCue("arcade.bookmoth.land");
          if (moth) effects.burst(moth, "scrap", 14);
        }
        gone.push({ bite: event.bite, eaten: true });
        next = "swoop";
        lines.push(<span key={`land-${event.bite.key}`}>It ate <em><GameText text={event.bite.card.answer} format={event.bite.card.format} /></em> and {plural(event.bite.size, "page")} with it.</span>);
        words.push(`It ate ${recessPlainText(event.bite.card.answer)} and ${plural(event.bite.size, "page")} with it. ${plural(event.pages, "page")} left.`);
        break;
      }
      case "daze":
        playCue("arcade.bookmoth.daze", { pitch: Math.min(12, now.combo - 1) });
        next = "daze";
        lines.push(<span key="daze">Three in a row: it is dazed and misses its turn.</span>);
        words.push("Three in a row. The moth is dazed and misses its turn.");
        break;
      case "mood":
        if (!now.events.some(other => other.type === "warning")) playCue("arcade.bookmoth.warning", { intensity: 0.6 });
        lines.push(<span key="mood">It is {MOODS[event.mood].toLowerCase()} now, and bites faster.</span>);
        words.push(`It is ${MOODS[event.mood].toLowerCase()} now.`);
        break;
      case "tool": {
        playCue(`arcade.bookmoth.${event.tool}`);
        setUsed(last => ({ tool: event.tool, count: (last?.count ?? 0) + 1 }));
        const tool = TOOLS.find(item => item.id === event.tool)!;
        lines.push(<span key="tool">{event.tool === "lamp" ? `The lamp burns ${plural(event.slips.length, "slip")} that fitted nowhere.` : event.tool === "smoke" ? "Smoke: every bite lands a turn later." : "Taped: two pages back."}</span>);
        words.push(`${tool.name} ${tool.does}.`);
        break;
      }
      case "sure": {
        playCue("arcade.bookmoth.select");
        const told = event.on ? "Sure: the next slip counts double, and costs a page if it is wrong." : "Not sure. The next slip counts once.";
        lines.push(<span key="sure">{told}</span>);
        words.push(told);
        break;
      }
      case "warning": playCue("arcade.bookmoth.warning"); break;
      case "won":
        playCue("arcade.bookmoth.win");
        next = "gone";
        lines.push(<span key="won">The last of its dust is off. It leaves by the window.</span>);
        words.push("The moth leaves. The page is saved.");
        break;
      case "lost":
        playCue("arcade.bookmoth.lose");
        next = "feast";
        lines.push(<span key="lost">No pages left. It is full, and none the wiser.</span>);
        words.push("No pages left.");
        break;
    }
    if (now.phase === "play" && now.events.some(event => event.type === "bite")) words.push(tableAloud(now));
    if (lines.length) setNews(<>{lines}</>);
    if (words.length) say(words.join(" "));
    if (now.events.some(event => event.type === "mend" || event.type === "chew")) {
      setSettled(gone);
      setPose(next);
      setMarked(null);
    }
  }

  // The opening table was laid before anything was running.
  useEffect(() => { if (running && state.turn === 1) say(tableAloud(state)); }, [running]);

  /** The slip goes to the hole first; the rules judge it when it gets there. */
  function play(slipKey: number, biteKey: number | null) {
    if (!running || flying.current || biteKey === null) return;
    const before = rules.live.current;
    if (mothPlay(before, slipKey, biteKey) === before) return;
    const slip = slips.current.get(slipKey), hole = holes.current.get(biteKey);
    const place = document.activeElement === slip ? before.hand.findIndex(item => item.key === slipKey) : -1;
    const land = () => {
      flying.current = null;
      act(now => mothPlay(now, slipKey, biteKey));
      // The slip that had the focus is gone; the one now in its place takes it.
      if (place >= 0) requestAnimationFrame(() => {
        if (document.activeElement !== document.body) return;
        const hand = rules.live.current.hand, neighbour = hand[Math.min(place, hand.length - 1)];
        if (neighbour) slips.current.get(neighbour.key)?.focus({ preventScroll: true });
      });
    };
    if (calm || !slip?.animate || !hole) { land(); return; }
    setPose("flutter");
    playCue("arcade.bookmoth.move");
    // Measured from where the slip belongs in the hand, wherever a drag has taken it.
    const start = getComputedStyle(slip).transform;
    slip.style.transform = "none";
    const from = slip.getBoundingClientRect(), to = hole.getBoundingClientRect();
    slip.style.transform = "";
    const flight = slip.animate([
      { transform: start },
      { transform: `${start === "none" ? "" : start} scale(.94)`, offset: .4 },
      { transform: `translate(${to.left + to.width / 2 - from.left - from.width / 2}px, ${to.top + to.height / 2 - from.top - from.height / 2}px) rotate(0deg) scale(.86)` },
    ], { duration: FLY_MS });
    flying.current = flight;
    flight.onfinish = land;
    flight.oncancel = () => { flying.current = null; };
  }

  // ── dragging a slip onto a hole does what tapping it does ──
  const drag = useRef<{ key: number; x: number; y: number; moved: boolean } | null>(null), dropped = useRef(false);
  const stripAt = (x: number, y: number) => {
    const hit = document.elementsFromPoint(x, y).map(element => element.closest<HTMLElement>("[data-bite]")).find(Boolean);
    return hit ? Number(hit.dataset.bite) : null;
  };
  function dragStart(event: ReactPointerEvent<HTMLButtonElement>, key: number) {
    dropped.current = false;
    if (event.button !== 0 || !running || flying.current) return;
    drag.current = { key, x: event.clientX, y: event.clientY, moved: false };
  }
  function dragMove(event: ReactPointerEvent<HTMLButtonElement>) {
    const held = drag.current;
    if (!held) return;
    const dx = event.clientX - held.x, dy = event.clientY - held.y;
    if (!held.moved && Math.hypot(dx, dy) < 8) return;
    if (!held.moved) { held.moved = true; event.currentTarget.setPointerCapture(event.pointerId); event.currentTarget.dataset.held = "true"; }
    event.currentTarget.style.transform = `translate(${dx}px, ${dy}px) rotate(0deg)`;
    setOver(stripAt(event.clientX, event.clientY));
  }
  function dragEnd(event: ReactPointerEvent<HTMLButtonElement>, released: boolean) {
    const held = drag.current;
    drag.current = null;
    if (!held?.moved) return;
    // The click that follows a drag is not a second play.
    dropped.current = true;
    const slip = event.currentTarget, bite = stripAt(event.clientX, event.clientY);
    delete slip.dataset.held;
    if (released && bite !== null) play(held.key, bite);
    slip.style.transform = "";
    setOver(null);
  }

  const mark = (key: number) => { if (key !== target) playCue("arcade.bookmoth.move"); setMarked(key); };
  /** A tool that cannot be used yet says what it does and what it is waiting for: a phone has no room to say it beside the tool. */
  function use(tool: MothTool) {
    const now = rules.live.current;
    if (!running || now.phase !== "play") return;
    if (toolReady(now, tool)) { act(state => mothTool(state, tool)); return; }
    const { name, does } = TOOLS.find(item => item.id === tool)!, short = now.sparks < TOOL_COST[tool];
    const wait = short ? `It costs ${plural(TOOL_COST[tool], "spark")} and you have ${now.sparks}. Each mend earns one.`
      : tool === "tape" ? "No page is missing yet." : "Every slip here fits somewhere.";
    playCue("arcade.bookmoth.move");
    setNews(<><span><b>{name}</b> {does}.</span><span>{wait}</span></>);
    say(`${name} ${does}. ${wait}`);
  }
  useEffect(() => {
    if (!running) return;
    const onKey = (event: KeyboardEvent) => {
      const key = plainKey(event)?.toLowerCase();
      if (!key || event.repeat) return;
      const slip = /^[1-6]$/.test(key) ? state.hand[Number(key) - 1] : undefined;
      const tool = TOOLS.find(item => item.key === key), bite = /^[a-c]$/.test(key) ? state.bites[key.charCodeAt(0) - 97] : undefined;
      if (slip) play(slip.key, target);
      else if (tool) use(tool.id);
      else if (bite) mark(bite.key);
      else if (key === "s") act(mothSure);
      else if ((key === "arrowup" || key === "arrowdown") && state.bites.length > 1) {
        const at = state.bites.findIndex(item => item.key === target), to = (at + (key === "arrowdown" ? 1 : -1) + state.bites.length) % state.bites.length;
        mark(state.bites[to].key);
      } else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const aimed = state.bites.find(bite => bite.key === target);
  const done = state.phase === "done";
  // A line keeps its place in the column while it is being mended or eaten.
  const page = [...settled, ...state.bites.map(bite => ({ bite, eaten: null }))].sort((a, b) => a.bite.key - b.bite.key);
  return <div className="bm" data-sure={state.sure || undefined} data-calm={calm || undefined}>
    <div ref={night} className="bm-night">
      <Moth mood={state.mood} pose={pose} words={state.eaten.map(recessPlainText)}
        combo={state.combo} shed={state.maxDust - state.dust} tool={used} />
      <p className="bm-news">{news ?? <span>It has eaten the words out of your lesson. Put them back.</span>}</p>
      <div className="bm-dust">
        <span>{done && state.won ? "Gone" : MOODS[state.mood]}</span>
        <span className="bm-dust-bar" aria-hidden="true"><i style={{ transform: `scaleX(${state.dust / state.maxDust})` }} /></span>
        <span>{state.dust} dust</span>
      </div>
    </div>

    <ol className="bm-page" aria-label="Bites">
      {page.map(({ bite, eaten }) => eaten !== null ? <li key={`gone-${bite.key}`} className="bm-bite" data-settled={eaten ? "eaten" : "mended"}>
        <span className="bm-lands"><KeatingGlyph name={eaten ? "x" : "check"} size={18} /></span>
        <span className="bm-line"><GapText text={bite.card.cue} hole={<b className="bm-filled"><GameText text={bite.card.answer} format={bite.card.format} /></b>} /></span>
        <span className="bm-cost">{eaten ? `Eaten, −${bite.size}` : "Mended"}</span>
      </li> : <li key={bite.key}>
        <button type="button" className="bm-bite" data-bite={bite.key} data-marked={(over ?? target) === bite.key || undefined} data-due={bite.lands === 1 || undefined} aria-pressed={bite.key === target}
          ref={element => { if (element) strips.current.set(bite.key, element); else strips.current.delete(bite.key); }} disabled={done} onClick={() => mark(bite.key)}>
          <span className="bm-lands"><b>{bite.lands}</b><small>{bite.lands === 1 ? "turn" : "turns"}</small></span>
          <span className="bm-line"><GapText text={bite.card.cue} hole={<span className="bm-hole" ref={element => { if (element) holes.current.set(bite.key, element); else holes.current.delete(bite.key); }}><span className="arc-sr">blank</span></span>} /></span>
          <span className="bm-cost">
            <kbd>{letter(state.bites.indexOf(bite))}</kbd>
            <span>{plural(bite.size, "page")}</span>
            {bite.again && <span className="bm-again">missed before</span>}
          </span>
        </button>
      </li>)}
    </ol>

    <div className="bm-desk">
      <ol className="bm-hand" aria-label="Your slips">
        {state.hand.map((slip, index) => <SlipCard key={slip.key} slip={slip} index={index} tried={Boolean(aimed?.tried.includes(textKey(slip.text)))} disabled={done}
          hold={element => { if (element) slips.current.set(slip.key, element); else slips.current.delete(slip.key); }}
          onPlay={() => { if (dropped.current) dropped.current = false; else play(slip.key, target); }} onDown={event => dragStart(event, slip.key)} onMove={dragMove} onUp={event => dragEnd(event, true)} onCancel={event => dragEnd(event, false)} />)}
      </ol>
      <div className="bm-tools">
        <button type="button" className="bm-sure" aria-pressed={state.sure} disabled={done} onClick={() => act(mothSure)}>
          <kbd>S</kbd><b>I’m sure</b><small>Double dust. A page if wrong.</small>
        </button>
        <span className="bm-sparks">
          <span className="arc-sr">{plural(state.sparks, "spark")}</span>
          <span aria-hidden="true">{Array.from({ length: MOTH_CHARGE }, (_, index) => <i key={index} data-on={index < state.sparks || undefined} />)}</span>
          <small>A spark for each mend</small>
        </span>
        {TOOLS.map(tool => <button key={tool.id} type="button" className="bm-tool" aria-disabled={!toolReady(state, tool.id) || undefined} onClick={() => use(tool.id)}>
          <kbd>{tool.key}</kbd>
          <span className="bm-prop" aria-hidden="true">
            <GameArt src={`/games/bookmoth/${tool.id}-1.webp`} /><KeatingGlyph name={tool.glyph} size={16} />
          </span>
          <b>{tool.name}</b>
          <span className="bm-price" aria-hidden="true">{Array.from({ length: TOOL_COST[tool.id] }, (_, index) => <i key={index} />)}</span>
          <small>{tool.does}<span className="arc-sr">, costs {plural(TOOL_COST[tool.id], "spark")}</span></small>
        </button>)}
      </div>
    </div>
  </div>;
}

function SlipCard({ slip, index, tried, disabled, hold, onPlay, onDown, onMove, onUp, onCancel }: {
  slip: Slip; index: number; tried: boolean; disabled: boolean; hold(element: HTMLButtonElement | null): void; onPlay(): void;
  onDown(event: ReactPointerEvent<HTMLButtonElement>): void; onMove(event: ReactPointerEvent<HTMLButtonElement>): void;
  onUp(event: ReactPointerEvent<HTMLButtonElement>): void; onCancel(event: ReactPointerEvent<HTMLButtonElement>): void;
}) {
  return <li style={{ "--tilt": `${((slip.key * 37) % 7 - 3) * 0.35}deg` } as CSSProperties}>
    <button ref={hold} type="button" className="bm-slip" aria-disabled={tried || undefined} disabled={disabled} onClick={onPlay}
      onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onCancel}>
      <kbd>{index + 1}</kbd>
      <span><GameText text={slip.text} format={slip.format} /></span>
      {tried && <small>not here</small>}
    </button>
  </li>;
}
