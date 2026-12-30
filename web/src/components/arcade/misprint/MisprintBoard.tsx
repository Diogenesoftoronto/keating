import { type CSSProperties, useEffect, useLayoutEffect, useRef, useState } from "react";
import { preload } from "react-dom";
import {
  MISPRINT_PAPER, createMisprint, misprintAdvance, misprintFeed, misprintHud, misprintMark, misprintNext, misprintStrike, misprintSummary,
  type MisprintSheet, type MisprintState, type PageProof, type PrintedLine,
} from "../../../keating/arcade/misprint";
import { recessPlainText } from "../../../keating/habits/recess-lesson";
import { playCue } from "../../../keating/sound/cue";
import { GameText, MarkedText } from "../ArcadeText";
import { plainKey, type BoardProps } from "../board";
import { GameArt } from "../GameArt";
import { useRules } from "../use-rules";
import "./misprint.css";

const REST_MS = 1900, PROVED_MS = 2200;
const END_MS = 900;
/** A line keeps one key for as long as it is on the paper. One more key than lines, so a late press never lands on the line that has just been printed. */
const LINE_KEYS = 5;
const lineKey = (key: number) => key % LINE_KEYS + 1;
/** A listing keeps the numbers its lines have in the file, so its keys are letters: beside those, digits would name the wrong line. */
const proofKey = (proof: PageProof, index: number) => proof.firstLine === undefined ? String(index + 1) : String.fromCharCode(65 + index);
const proofNumber = (proof: PageProof, index: number) => (proof.firstLine ?? 1) + index;
const WARNING_MS = 650;
const PENCIL = "/games/misprint/pencil-1.webp", BLOT = "/games/misprint/blot-1.webp", STAMP = "/games/misprint/stamp-1.webp";

/** The last line to go under the roller unmarked. */
interface Departed { line: PrintedLine; wrong: boolean }

type SheetKind = "edition" | "late" | "proof";
const kindOf = (sheet: MisprintSheet): SheetKind => sheet.type === "proof" ? "proof" : sheet.late ? "late" : "edition";
/** What to do on each kind of sheet, and what is said of it on the sheet before. */
const SHEETS: Record<SheetKind, { rule: string; coming: string }> = {
  edition: { rule: "Strike the wrong lines. Leave the true ones alone.", coming: "Next, another run of lines. Strike the wrong ones." },
  late: { rule: "Lines you have seen are back, and some have changed. Strike the wrong ones.", coming: "Last, the late edition. Lines come back, and some of them have changed." },
  proof: { rule: "Exactly one line is wrong. Strike it.", coming: "Next, a page proof. Exactly one line on it is wrong." },
};
/** Code is read out as it stands: every sign in it counts. */
const plain = (text: string, format?: PageProof["format"]) => format === "code" ? text.trim() : recessPlainText(text);
const spoken = (line: { lead?: string; text: string }, format?: PageProof["format"]) => plain(`${line.lead ? `${line.lead} ` : ""}${line.text}`, format);

export default function MisprintBoard({ content, seed, level, running, timed, calm, effects, onHud, onEnd, say, standing }: BoardProps) {
  // These appear for the first time on a hit. Fetch them while the start card is up.
  for (const src of [PENCIL, BLOT, STAMP]) preload(src, { as: "image" });
  const root = useRef<HTMLDivElement>(null);
  const wheel = useRef<HTMLSpanElement>(null);
  const rail = useRef<HTMLSpanElement>(null), head = useRef<HTMLSpanElement>(null), left = useRef<HTMLSpanElement>(null);
  const next = useRef<HTMLButtonElement>(null);
  /** Play time since the sheet in view was finished. */
  const held = useRef(0);
  const [departed, setDeparted] = useState<Departed | null>(null);

  const rules = useRules<MisprintState>({ create: () => createMisprint(content, { seed, level, timed }), advance: misprintAdvance, paint, onEvents, running });
  const { state, act } = rules;
  const { proof } = state;
  const sheet = state.sheets[state.index], coming = state.sheets[state.index + 1];
  const waiting = state.phase === "rest" || state.phase === "proved";
  const [turn, setTurn] = useState(0);
  const near = useRef(false);
  // A proof that was missed waits for the learner; everything else moves on by itself.
  const missedProof = state.phase === "proved" && !state.sheetClean;

  useEffect(() => { standing.current = () => misprintSummary(rules.live.current, true); });
  useEffect(() => { onHud(misprintHud(state)); }, [state, onHud]);
  useEffect(() => {
    if (state.phase !== "done" || !running) return;
    const timer = setTimeout(() => onEnd(misprintSummary(rules.live.current)), END_MS);
    return () => clearTimeout(timer);
  }, [state.phase, running]);
  // A moving sheet can take the focused line or the Feed button away with it.
  useLayoutEffect(() => {
    if (!running) return;
    if (missedProof) next.current?.focus({ preventScroll: true });
    else if (document.activeElement === document.body) root.current?.closest<HTMLElement>(".arc-stage")?.focus({ preventScroll: true });
  }, [running, state.paper, state.phase, missedProof]);
  // The first line's words have to be heard too, and it was printed before anything was running.
  useEffect(() => { if (running && state.nextKey === 1 && state.paper[0]) say(`Line ${lineKey(0)}: ${spoken(lineWords(state.paper[0]))}`); }, [running]);

  function paint(now: MisprintState, ms: number) {
    const resting = now.phase === "rest" || now.phase === "proved";
    held.current = resting ? held.current + ms : 0;
    if (now.phase === "rest" && held.current > REST_MS) act(misprintNext);
    if (now.phase === "proved" && now.sheetClean && held.current > PROVED_MS) act(misprintNext);
    const share = !now.timed || resting || now.phase === "done" ? 0 : now.phase === "proof" ? now.proofMs / now.proof!.budgetMs : 1 - now.feedMs / now.waitMs;
    const approaching = now.phase === "edition" && now.timed && now.feedMs <= WARNING_MS;
    if (near.current !== approaching) {
      near.current = approaching;
      root.current?.toggleAttribute("data-near", approaching);
      if (approaching) playCue("arcade.misprint.warning", { intensity: 0.65 });
    }
    if (rail.current && head.current) {
      head.current.style.transform = calm ? "none" : `translateX(${(share * (rail.current.clientWidth - head.current.offsetWidth)).toFixed(1)}px)`;
    }
    const seconds = now.phase === "proof" ? Math.ceil((now.proof!.budgetMs - now.proofMs) / 1000) : Math.ceil(now.feedMs / 1000);
    const words = !now.timed || resting || now.phase === "done" ? "" : now.phase === "proof" ? `${seconds} s left` : `Paper moves in ${seconds} s`;
    if (left.current && left.current.textContent !== words) left.current.textContent = words;
  }

  function onEvents(now: MisprintState) {
    for (const event of now.events) switch (event.type) {
      case "sheet":
        setDeparted(null);
        if (event.sheet.type === "proof") {
          playCue("arcade.misprint.type");
          say(`Page proof. ${recessPlainText(now.proof!.prompt)}. ${now.proof!.lines.map((line, index) => `Line ${proofNumber(now.proof!, index)}: ${spoken(line, now.proof!.format)}.`).join(" ")}`);
        }
        break;
      case "feed":
        setTurn(value => value + 1);
        playCue("arcade.misprint.move", { intensity: 0.65 });
        if (now.phase === "rest") playCue("arcade.misprint.stamp");
        break;
      case "print": {
        const line = now.paper.find(item => item.key === event.key);
        playCue("arcade.misprint.type");
        if (line) say(`Line ${lineKey(line.key)}: ${spoken(lineWords(line))}`);
        break;
      }
      case "strike": {
        const print = now.paper.find(item => item.key === event.key)!.print;
        playCue("arcade.misprint.correct", { pitch: Math.min(12, event.combo - 1) });
        if (event.combo >= 3) playCue("arcade.misprint.combo", { pitch: Math.min(12, event.combo - 1) });
        if (wheel.current) effects.burst(wheel.current, "dust", Math.min(18, 4 + event.combo * 2));
        say(`Struck. It should read: ${recessPlainText(print.right)}`);
        break;
      }
      case "stet": {
        playCue("arcade.misprint.wrong");
        say(`That one was true. ${inkLeft(event.ink)}`);
        break;
      }
      case "slip":
        playCue("arcade.misprint.wrong");
        setDeparted({ line: event.line, wrong: true });
        say(`A misprint got through. It should read: ${recessPlainText(event.line.print.right)}. ${inkLeft(event.ink)}`);
        break;
      case "pass": setDeparted({ line: event.line, wrong: false }); break;
      case "found": {
        if (wheel.current) effects.burst(wheel.current, "dust", Math.min(18, 4 + event.combo * 2));
        playCue("arcade.misprint.correct", { pitch: Math.min(12, Math.max(0, event.combo - 1)) });
        say(`Found it. It should read: ${plain(now.proof!.fix, now.proof!.format)}`);
        break;
      }
      case "wrongline":
        playCue("arcade.misprint.wrong");
        say(`Line ${proofNumber(now.proof!, event.line)} is right. ${inkLeft(event.ink)}`);
        break;
      case "shown":
        if (!now.events.some(item => item.type === "wrongline")) playCue("arcade.misprint.wrong");
        say(`It was line ${proofNumber(now.proof!, now.proof!.wrong)}. It should read: ${plain(now.proof!.fix, now.proof!.format)}`);
        break;
      case "ink": playCue("arcade.misprint.streak"); say("Five clean strikes: a drop of ink back."); break;
      case "warning": playCue("arcade.misprint.warning"); break;
      case "won": playCue("arcade.misprint.win"); break;
      case "lost": playCue("arcade.misprint.lose"); say("Out of ink."); break;
    }
  }

  const strike = (key: number) => act(now => misprintStrike(now, key));
  const mark = (line: number) => act(now => misprintMark(now, line));
  useEffect(() => {
    if (!running) return;
    const onKey = (event: KeyboardEvent) => {
      const key = plainKey(event);
      if (!key || event.repeat) return;
      const onButton = Boolean((event.target as Element).closest?.("button, a"));
      if (waiting) {
        if ((key === "Enter" || key === " ") && !onButton) { event.preventDefault(); act(misprintNext); }
        return;
      }
      const named = state.phase === "proof" ? proof!.lines.findIndex((_, index) => proofKey(proof!, index) === key.toUpperCase()) : -1;
      if (named >= 0) {
        event.preventDefault();
        mark(named);
      } else if (state.phase === "edition" && /^[1-9]$/.test(key)) {
        event.preventDefault();
        const line = state.paper.find(item => lineKey(item.key) === Number(key));
        if (line) strike(line.key);
      } else if (key.toLowerCase() === "f" && state.phase === "edition") {
        event.preventDefault();
        act(misprintFeed);
      } else if (key === "ArrowDown" || key === "ArrowUp") {
        event.preventDefault();
        const all = [...root.current!.querySelectorAll<HTMLButtonElement>(".mp-line")], at = all.indexOf(document.activeElement as HTMLButtonElement);
        all[at < 0 ? key === "ArrowDown" ? 0 : all.length - 1 : Math.max(0, Math.min(all.length - 1, at + (key === "ArrowDown" ? 1 : -1)))]?.focus({ preventScroll: true });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const rows = proof ? null : state.paper.map((line, index) => {
    const { lead, right } = line.print;
    // A line is printed at the foot of the paper and moves up a place at a time, until it is the one under the roller.
    return <li key={line.key} data-bar={line.key % 2} style={{ gridRow: (state.left ? MISPRINT_PAPER - state.paper.length : 0) + index + 1 }}>
      <button type="button" className="mp-line" data-mark={line.mark} aria-disabled={line.mark !== "open" || undefined}
        onClick={() => strike(line.key)}>
        <span className="mp-key" aria-hidden="true">{lineKey(line.key)}</span>
        <span className="mp-text">
          {lead && <span className="mp-lead"><GameText text={lead} /></span>}
          {line.mark === "struck" ? <><MarkedText printed={line.text} right={right} /><Stroke /></> : <GameText text={line.text} />}
        </span>
        {line.mark === "stet" && <span className="mp-note">stet: this one was true</span>}
      </button>
    </li>;
  });

  return <div ref={root} className="mp" data-sheet={proof ? "proof" : "edition"}
    style={{ "--mp-run": Math.min(6, state.combo) } as CSSProperties}>
    <div className="mp-tray" data-wrong={departed?.wrong || undefined}>
      {departed ? <p key={departed.line.key} className="mp-out">
        <strong>{departed.wrong ? "Went to print wrong" : "Printed, and true"}</strong>
        <span>
          {departed.line.print.lead && <small><GameText text={departed.line.print.lead} /></small>}
          {departed.wrong ? <MarkedText printed={departed.line.text} right={departed.line.print.right} /> : <GameText text={departed.line.text} />}
        </span>
      </p> : <p className="mp-out mp-out--rule"><strong>Sheet {state.index + 1} of {state.sheets.length}</strong><span>{SHEETS[kindOf(sheet)].rule}</span></p>}
    </div>
    <div className="mp-press">
      <div className="mp-roller" aria-hidden="true">
        <GameArt className="mp-cap" src="/games/misprint/left-1.webp" />
        <GameArt className="mp-drum" src="/games/misprint/roller-1.webp" />
        <GameArt className="mp-cap mp-cap--right" src="/games/misprint/right-1.webp" />
        <span key={turn} className="mp-shine" />
        <span className="mp-wheel" ref={wheel} style={{ transform: calm ? "none" : `rotate(${turn * 88}deg)` }}>
          <GameArt src="/games/misprint/wheel-1.webp" />
        </span>
      </div>
      <div className="mp-paper">
        <span key={`feed-${turn}`} className="mp-holes" aria-hidden="true" />
        {state.events.some(event => ["stet", "slip", "wrongline", "shown"].includes(event.type)) &&
          <span className="mp-blot" key={`ink-${state.ink}`} aria-hidden="true"><GameArt src={BLOT} /></span>}
        {proof ? <div key={state.index} className="mp-proof" data-format={proof.format} data-numbered={proof.firstLine !== undefined || undefined}>
          <p className="mp-prompt"><GameText text={proof.prompt} /></p>
          <ol>
            {proof.lines.map((line, index) => {
              const wrong = index === proof.wrong, shown = state.phase !== "proof" && wrong, tried = state.tried.includes(index), empty = !line.text.trim();
              return <li key={index}>
                <button type="button" className="mp-line" data-mark={shown ? "struck" : tried ? "stet" : state.phase === "proof" && !empty ? "open" : "plain"} disabled={empty} aria-disabled={state.phase !== "proof" || tried || empty || undefined}
                  onClick={() => mark(index)}>
                  <span className="mp-key" aria-hidden="true">{proofKey(proof, index)}</span>
                  {proof.firstLine !== undefined && <span className="mp-number" aria-hidden="true">{proofNumber(proof, index)}</span>}
                  <span className="mp-text">
                    {line.lead && <span className="mp-lead"><GameText text={line.lead} /></span>}
                    {shown ? <><MarkedText printed={line.text} right={proof.fix} format={proof.format} />{state.events.some(event => event.type === "found") && <Stroke />}</> : <GameText text={line.text || " "} format={proof.format} />}
                  </span>
                  {tried && <span className="mp-note">stet: this one is right</span>}
                </button>
              </li>;
            })}
          </ol>
        </div> : rows!.length ? <ol className="mp-lines" style={{ gridTemplateRows: `repeat(${MISPRINT_PAPER}, minmax(min-content, 1fr))` }}>{rows}</ol> : <div className="mp-rest">
          <span className="mp-stamp" aria-hidden="true"><GameArt src={STAMP} /></span>
          <strong>{state.phase === "done" ? "That was the last sheet." : state.sheetClean ? "A clean sheet." : "Out it goes, mistakes and all."}</strong>
          {state.phase !== "done" && coming && <span>{SHEETS[kindOf(coming)].coming}</span>}
        </div>}
      </div>
      <span ref={rail} className="mp-rail" aria-hidden="true">
        <span ref={head} className="mp-head"><GameArt src="/games/misprint/carriage-1.webp" /></span>
      </span>
    </div>
    <div className="mp-foot">
      {waiting ? <button ref={next} type="button" className="arc-key" data-primary={missedProof || undefined} onClick={() => act(misprintNext)}>{coming ? "Next sheet" : "See the results"}</button>
        : state.phase === "edition" ? <button type="button" className="arc-key" onClick={() => act(misprintFeed)}>Feed the paper <kbd>F</kbd></button> : <span />}
      <span ref={left} className="mp-left" data-urgent={state.phase === "proof" && state.warned || undefined} />
    </div>
  </div>;
}

const lineWords = (line: PrintedLine) => ({ ...(line.print.lead ? { lead: line.print.lead } : {}), text: line.text });
const inkLeft = (ink: number) => ink === 1 ? "One drop of ink left." : `${Math.max(0, ink)} drops of ink left.`;

/** Follow the first real correction, including a wrapped phrase or a line of code. */
function Stroke() {
  const stroke = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const node = stroke.current, text = node?.parentElement;
    const mark = text?.querySelector("del, ins")?.getClientRects()[0];
    if (!node || !text || !mark) return;
    const box = text.getBoundingClientRect();
    node.style.left = `${mark.left - box.left}px`;
    node.style.top = `${mark.top - box.top + mark.height / 2}px`;
    node.style.width = `${mark.width}px`;
  }, []);
  return <span className="mp-stroke" ref={stroke} aria-hidden="true">
    <span><GameArt src={PENCIL} /></span>
  </span>;
}
