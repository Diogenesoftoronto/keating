import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { plainLength } from "../../../keating/arcade/session";
import { TRACE_FUSES, createTrace, traceAdvance, traceFollows, traceHud, traceNext, tracePick, traceSummary, traceTimeLeft, type TraceState } from "../../../keating/arcade/trace";
import { recessPlainText } from "../../../keating/habits/recess-lesson";
import { playCue } from "../../../keating/sound/cue";
import { GameArt } from "../GameArt";
import { GameText } from "../ArcadeText";
import { plainKey, type BoardProps } from "../board";
import { useRules } from "../use-rules";
import { between, columnsFor, fromBattery, lanesBetween, toLamp, track, wirePath, type Box, type Point } from "./wiring";
import "./trace.css";

/** How long the pulse takes over a finished circuit, and how long the lamp stays up after it. */
const REPLAY_MS = 950, LIT_MS = 2100;
const END_MS = 900;
/** What 1rem is when the learner has asked for no other text size, in pixels. */
const READING_SIZE = 20.8;

interface Layout { boxes: ReadonlyMap<number, Box>; battery: Point; lamp: Point; field: { w: number; h: number } }

const textOf = (state: TraceState, id: number) => state.circuit.nodes.find(node => node.id === id)!.text;
/** A wired step carries its place in the order, never a bare number: those are the keys of the steps still loose. */
const ordinal = (place: number) => `${place}${place % 100 > 10 && place % 100 < 14 ? "th" : ["th", "st", "nd", "rd"][place % 10] ?? "th"}`;

export default function TraceBoard({ content, seed, level, running, timed, calm, effects, onHud, onEnd, say, standing }: BoardProps) {
  const field = useRef<HTMLDivElement>(null), list = useRef<HTMLOListElement>(null);
  const battery = useRef<HTMLSpanElement>(null), lamp = useRef<HTMLSpanElement>(null);
  const fuses = useRef<HTMLSpanElement>(null);
  const cards = useRef(new Map<number, HTMLButtonElement>());
  const live = useRef<(SVGPathElement | null)[]>([]), dot = useRef<SVGGElement>(null);
  const gauge = useRef<HTMLSpanElement>(null), left = useRef<HTMLSpanElement>(null);
  const next = useRef<HTMLButtonElement>(null);
  /** Play time since the circuit in view was finished. */
  const held = useRef(0);
  const lit = useRef(false), passed = useRef(0);
  const [layout, setLayout] = useState<Layout | null>(null);
  const [width, setWidth] = useState(0);
  const [aim, setAim] = useState<number | null>(null);

  const rules = useRules<TraceState>({ create: () => createTrace(content, { seed, level, timed }), advance: traceAdvance, paint, onEvents, running });
  const { state, act } = rules;
  const { circuit } = state;
  const finished = state.phase !== "play", dark = state.lamp === "dark";

  useEffect(() => { standing.current = () => traceSummary(rules.live.current, true); });
  useEffect(() => { onHud(traceHud(state)); }, [state, onHud]);
  useEffect(() => {
    if (!running || state.phase !== "done") return;
    const timer = setTimeout(() => onEnd(traceSummary(rules.live.current)), END_MS);
    return () => clearTimeout(timer);
  }, [state.phase, running]);
  useEffect(() => { if (state.phase === "dark") next.current?.focus({ preventScroll: true }); }, [state.phase]);

  // ── where everything is ──
  useLayoutEffect(() => {
    const root = field.current, grid = list.current;
    if (!root || !grid) return;
    const measure = () => {
      const boxes = new Map([...cards.current].map(([id, card]) => [id, { x: card.offsetLeft, y: card.offsetTop, w: card.offsetWidth, h: card.offsetHeight }]));
      const pin = (element: HTMLElement, x: number, y: number) => ({ x: element.offsetLeft + element.offsetWidth * x, y: element.offsetTop + element.offsetHeight * y });
      // In the pixels of the standard reading size: larger text needs the room of fewer cards.
      setWidth(root.clientWidth * READING_SIZE / parseFloat(getComputedStyle(document.documentElement).fontSize));
      if (boxes.size) setLayout({ boxes, battery: pin(battery.current!, .28, .94), lamp: pin(lamp.current!, 1.18, .78), field: { w: root.clientWidth, h: root.clientHeight } });
    };
    measure();
    const observer = new ResizeObserver(measure);
    // A card grows when its tag does, and takes its pins with it.
    for (const element of [root, grid, ...cards.current.values()]) observer.observe(element);
    return () => observer.disconnect();
  }, [circuit]);

  const columns = useMemo(() => columnsFor(circuit.nodes.length, width || 720, Math.max(...circuit.nodes.map(node => plainLength(node.text)))), [circuit, width]);
  const wires = useMemo(() => {
    if (!layout || !state.wired.every(id => layout.boxes.has(id))) return null;
    const lanes = lanesBetween([...layout.boxes.values()], layout.field), hops = circuit.steps.length + 1;
    const box = (id: number) => layout.boxes.get(id)!;
    const reach = (hop: number, to: Box) => {
      const offset = track(hop, hops, lanes.reach);
      return hop === 0 ? fromBattery(layout.battery, to, lanes, offset) : between(box(state.wired[hop - 1]), to, lanes, offset);
    };
    // Each stretch of wire runs on behind its card to the pin on the far side, where the next one starts.
    const laid = state.wired.map((id, hop) => wirePath([...reach(hop, box(id)), { x: box(id).x + box(id).w, y: box(id).y + box(id).h / 2 }]));
    const last = state.wired.at(-1);
    return {
      laid, end: last === undefined ? layout.battery : { x: box(last).x + box(last).w, y: box(last).y + box(last).h / 2 },
      home: finished && last !== undefined ? wirePath([...toLamp(box(last), layout.lamp, lanes, track(hops - 1, hops, lanes.reach)), { ...layout.lamp, x: layout.lamp.x - 24 }]) : null,
      to: (id: number) => layout.boxes.has(id) ? wirePath(reach(state.wired.length, box(id))) : "",
    };
  }, [layout, state.wired, circuit, finished]);

  // ── what moves between events ──
  function paint(now: TraceState, ms: number) {
    held.current = now.phase === "play" ? 0 : held.current + ms;
    if (now.phase === "lit" && !lit.current && (calm || held.current >= REPLAY_MS)) {
      lit.current = true;
      field.current?.setAttribute("data-lit", "true");
      playCue("arcade.trace.lamp", { pan: .35 });
      if (lamp.current) effects.burst(lamp.current, "good", 26);
    }
    if (now.phase === "lit" && held.current > LIT_MS + (now.missedHops ? 900 : 0)) return act(traceNext);
    const paths = live.current.filter((path): path is SVGPathElement => path !== null);
    // In calm play the pulse steps from quarter to quarter of a hop and nothing glides.
    const at = now.phase === "play" ? calm ? Math.floor(now.pulse * 4) / 4 : now.pulse
      : now.lamp === "dark" ? 0 : (calm || now.phase === "done" ? 1 : Math.min(1, held.current / REPLAY_MS)) * paths.length;
    paths.forEach((path, hop) => { path.style.strokeDashoffset = String(1 - Math.max(0, Math.min(1, at - hop))); });
    const path = paths[Math.min(paths.length - 1, Math.floor(at))];
    const shown = !calm && Boolean(path) && at > 0 && (now.phase === "play" || (now.phase === "lit" && !lit.current));
    if (dot.current) dot.current.style.opacity = shown ? "1" : "0";
    if (shown && dot.current) {
      const spot = path.getPointAtLength(path.getTotalLength() * Math.min(1, at - Math.min(paths.length - 1, Math.floor(at))));
      dot.current.setAttribute("transform", `translate(${spot.x.toFixed(1)} ${spot.y.toFixed(1)})`);
    }
    // Follow the actual play clock, including the final replay, so pausing can't leave a queued chime.
    const reached = Math.floor(at);
    if (reached !== passed.current) {
      now.wired.forEach((id, hop) => cards.current.get(id)?.toggleAttribute("data-current", hop < reached));
      if (reached > passed.current && reached <= now.wired.length && !calm) {
        playCue("arcade.trace.pulse", { pitch: reached * 2, intensity: .68 });
      }
      passed.current = reached;
    }
    field.current?.toggleAttribute("data-warm", now.phase === "lit" && !lit.current && at > paths.length - 1);
    if (now.phase === "play" && now.timed) {
      const ahead = traceTimeLeft(now), seconds = Math.ceil(ahead / 1000);
      const share = Math.min(1, ahead / (now.circuit.hopMs * 3));
      if (gauge.current) gauge.current.style.transform = `scaleX(${calm ? Math.ceil(share * 8) / 8 : share.toFixed(3)})`;
      const words = now.waitMs > 0 ? `The pulse leaves in ${Math.ceil(now.waitMs / 1000)} s` : `${seconds} s of wire ahead of the pulse`;
      if (left.current && left.current.textContent !== words) left.current.textContent = words;
    }
    battery.current?.setAttribute("data-charge", String(now.timed && now.phase === "play" ? Math.min(4, Math.floor((1 - now.waitMs / now.circuit.leadMs) * 4.01)) : 4));
  }

  function onEvents(now: TraceState) {
    for (const event of now.events) switch (event.type) {
      case "wire": {
        const card = cards.current.get(event.node);
        const pan = card && layout ? card.offsetLeft / layout.field.w - .3 : 0;
        playCue("arcade.trace.wire", { pitch: Math.min(12, Math.max(0, event.combo - 1) * 2), pan });
        if (card) {
          effects.burst(card.querySelector(".trace-pin") ?? card, "good", 5 + Math.min(10, event.combo));
          effects.pop(card, `+${event.points}`, -2);
        }
        say(`Right: ${recessPlainText(textOf(now, event.node))}.`);
        break;
      }
      case "short": {
        playCue("arcade.trace.fuse", { pan: .3 });
        const blown = fuses.current?.children[event.fuses];
        if (blown) effects.burst(blown, "bad", 12);
        const remaining = event.fuses === 1 ? "one fuse left" : `${event.fuses} fuses left`;
        say(event.cause === "pick" ? `Not next. A fuse blew, ${remaining}.` : `The pulse met a loose end. A fuse blew, ${remaining}.`);
        break;
      }
      case "hint": say(`It is ${recessPlainText(textOf(now, event.node))}.`); break;
      case "warning": playCue("arcade.trace.warning"); break;
      case "lit": say(event.clean ? "Lamp lit, every step right first time." : "Lamp lit."); break;
      case "dark": say(`Out of fuses. In order: ${now.wired.map(id => recessPlainText(textOf(now, id))).join(", then ")}.`); break;
      case "deal":
        lit.current = false;
        passed.current = 0;
        held.current = 0;
        field.current?.removeAttribute("data-warm");
        field.current?.removeAttribute("data-lit");
        setAim(null);
        setLayout(null);
        playCue("arcade.trace.move");
        say(`${event.again ? "Once more" : `Circuit ${now.index + 1} of ${now.runs.length}`}. ${recessPlainText(now.circuit.item.prompt)}. ${event.back ? "This one runs backwards." : ""}`);
        break;
      case "won": playCue("arcade.trace.win"); break;
      case "lost": playCue("arcade.trace.lose"); break;
    }
  }

  // ── input ──
  const pick = (id: number) => act(now => tracePick(now, id));
  useEffect(() => {
    if (!running) return;
    const onKey = (event: KeyboardEvent) => {
      const key = plainKey(event);
      if (!key || event.repeat) return;
      if (finished) {
        if ((key === "Enter" || key === " ") && !(event.target as Element).closest?.("button, a")) { event.preventDefault(); act(traceNext); }
        return;
      }
      const chosen = /^[1-9]$/.test(key) ? circuit.nodes[Number(key) - 1] : undefined;
      if (chosen) { event.preventDefault(); pick(chosen.id); return; }
      const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[key];
      if (!step || !layout) return;
      event.preventDefault();
      const here = [...cards.current].find(([, card]) => card === document.activeElement)?.[0] ?? null;
      const from = here === null ? null : layout.boxes.get(here)!;
      // The nearest card that way; with none in hand, the first.
      const reached = [...layout.boxes].filter(([id, box]) => id !== here && (!from || (step[0] ? (box.x - from.x) * step[0] > 2 && Math.abs(box.y - from.y) < 3 : (box.y - from.y) * step[1] > 2)))
        .sort(([, a], [, b]) => from ? Math.hypot(a.x - from.x, a.y - from.y) - Math.hypot(b.x - from.x, b.y - from.y) : a.y - b.y || a.x - b.x)[0];
      if (reached) cards.current.get(reached[0])?.focus({ preventScroll: true });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // The step a wrong pick was made at, for the finished board to point back to.
  const from = state.wired.at(-1);
  const place = (step: number) => circuit.back ? circuit.offset + circuit.steps.length - step : circuit.offset + step + 1;
  return <div className="trace" data-phase={state.phase}>
    <header className="trace-brief">
      <p className="trace-what"><GameText text={circuit.item.prompt} /></p>
      {state.again && <span className="trace-again">Once more</span>}
      <span className="trace-way" data-back={circuit.back || undefined}>{circuit.back ? "Backwards: last to first" : "First to last"}</span>
    </header>
    <div ref={field} className="trace-field" style={{ "--run": Math.min(state.combo, 6) } as CSSProperties}>
      {wires && <svg className="trace-wires" aria-hidden="true">
        {[...wires.laid, ...(wires.home ? [wires.home] : [])].map((d, hop) =>
          <g key={`${state.dealt}-${hop}`} data-shown={dark || undefined}>
            {!dark && <path className="trace-jacket" d={d} />}
            <path className="trace-wire" d={d} />
            {!dark && <path className="trace-sheen" d={d} />}
          </g>)}
        {!dark && [...wires.laid, ...(wires.home ? [wires.home] : [])].map((d, hop) =>
          <path key={`live-${state.dealt}-${hop}`} ref={path => { live.current[hop] = path; }} className="trace-live" pathLength={1} d={d} />)}
        {state.phase === "play" && aim !== null && !state.wired.includes(aim) && !state.tried.includes(aim) && <path className="trace-aim" d={wires.to(aim)} />}
        {state.phase === "play" && <circle className="trace-end" data-urgent={state.warned || undefined} cx={wires.end.x} cy={wires.end.y} r={5} />}
        <g ref={dot} className="trace-pulse" style={{ opacity: 0 }}><circle r={16} /><circle r={7} /><circle r={3.5} /></g>
      </svg>}
      <div className="trace-top">
        <span ref={battery} className="trace-battery" aria-hidden="true" data-charge="0">
          <GameArt src="/games/trace/battery-1.webp" />
          <span><i /><i /><i /><i /></span>
        </span>
        <p className="trace-ask">
          {state.phase === "lit" ? <strong>{state.missedHops ? "Lamp lit." : "Lamp lit, and every step right first time."}</strong>
            : state.phase === "dark" || state.phase === "done" ? <strong>{state.phase === "done" ? "That was the last circuit." : "Out of fuses. This is the whole path."}</strong>
            : from === undefined ? "What comes first?"
            : <>What comes right {circuit.back ? "before" : "after"} <em><GameText text={textOf(state, from)} format={circuit.item.format} /></em>?</>}
        </p>
        <span key={state.dealt} ref={fuses} aria-hidden="true" className="trace-fuses">
          {Array.from({ length: TRACE_FUSES }, (_, index) =>
            <span key={index} data-blown={index >= state.fuses || undefined} data-risk={state.warned && index === state.fuses - 1 || undefined}>
              <GameArt src="/games/trace/fuse-1.webp" />
            </span>)}
        </span>
      </div>
      <ol ref={list} className="trace-nodes" style={{ "--cols": columns } as CSSProperties}>
        {circuit.nodes.map((node, index) => {
          const wired = state.wired.includes(node.id), tried = state.tried.includes(node.id), stray = node.step === null;
          const status = wired ? "wired" : tried ? "tried" : state.hint === node.id ? "hint" : finished && stray ? "stray" : undefined;
          const note = tried ? "Not next" : state.hint === node.id ? "This one" : finished && stray ? "Not in this path" : null;
          return <li key={`${state.dealt}-${node.id}`}>
            <button type="button" className="trace-node" data-state={status} aria-disabled={wired || tried || finished || undefined}
              ref={card => { if (card) cards.current.set(node.id, card); else cards.current.delete(node.id); }}
              onPointerEnter={() => setAim(node.id)} onPointerLeave={() => setAim(null)} onFocus={() => setAim(node.id)} onBlur={() => setAim(null)} onClick={() => pick(node.id)}>
              <span className="trace-pin" aria-hidden="true" />
              <span className="trace-tag" aria-hidden="true">{wired ? ordinal(place(node.step!)) : index + 1}</span>
              <span className="trace-text">{wired && <span className="arc-sr">Step {place(node.step!)}: </span>}<GameText text={node.text} format={circuit.item.format} /></span>
              {note && <span className="trace-note">{note}</span>}
            </button>
          </li>;
        })}
      </ol>
      <div className="trace-bottom">
        {state.phase === "play" ? timed && <div className="trace-gauge" data-urgent={state.warned || undefined}>
          <span ref={left}>The pulse is charging</span>
          <span className="trace-gauge-bar" aria-hidden="true"><i><span ref={gauge} /></i></span>
        </div> : state.phase !== "done" && <button ref={next} type="button" className="arc-key" data-primary={state.phase === "dark" || undefined} onClick={() => act(traceNext)}>
          {{ next: "Next circuit", again: "Next: one you missed", end: "See the results" }[traceFollows(state)]}
        </button>}
        <span ref={lamp} className="trace-lamp" aria-hidden="true">
          <GameArt className="trace-cold" src="/games/trace/cold-1.webp" />
          <GameArt className="trace-hot" src="/games/trace/hot-1.webp" />
          <svg viewBox="0 0 48 56"><path className="trace-glass" d="M24 4C14 4 7 11 7 20c0 7 4 10 6 14 1 2 1.5 4 1.5 6h19c0-2 .5-4 1.5-6 2-4 6-7 6-14 0-9-7-16-17-16z" /><path className="trace-filament" d="M17 38V25l3.5-4 3.5 4 3.5-4 3.5 4v13" /><path className="trace-cap" d="M15 43h18M16.5 47.5h15M20 52h8" /></svg>
        </span>
      </div>
    </div>
  </div>;
}
