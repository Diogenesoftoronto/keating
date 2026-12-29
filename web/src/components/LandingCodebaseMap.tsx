import { useEffect, useMemo, useRef, useState } from "react";
import { usePostHog } from "@posthog/react";
import { KeatingGlyph } from "../design-system/glyphs";
import { useMediaQuery } from "../hooks/use-media-query";
import { codebaseMap, type CodebaseMap } from "../keating/codebase/map";
import { emptyRecord } from "../keating/codebase/progress";
import { appHref } from "../lib/landing-address";
import { MapStage } from "./codebase/atlas/MapStage";
import { CodeSpans } from "./lesson/CodeSpans";
import { CODEBASE_FILE, codebaseChoices, codebaseQuestion, codebaseReply, FLASK, lineAddress, type LandingCodebase } from "./landing-codebase";
import "./codebase/atlas/atlas.css";

const none: ReadonlySet<string> = new Set();
const nothing = () => { /* The page shows no course and no single links. */ };

/** Flask as Keating draws it, with one question that the map and then the code answer. */
export default function LandingCodebaseMap() {
  const [codebase, setCodebase] = useState<LandingCodebase>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const leaving = new AbortController();
    fetch(CODEBASE_FILE, { signal: leaving.signal }).then(answer => answer.ok ? answer.json() : Promise.reject(answer.status))
      .then(setCodebase, () => { if (!leaving.signal.aborted) setFailed(true); });
    return () => leaving.abort();
  }, []);
  if (codebase) return <Explorer codebase={codebase} map={codebaseMap(codebase.index)} />;
  return <p className="lp-map-wait" role="status">{failed ? <>The map did not load. <a href={appHref(FLASK.address)}>See it in Keating</a></> : `Drawing ${FLASK.name}…`}</p>;
}

function Explorer({ codebase, map }: { codebase: LandingCodebase; map: CodebaseMap }) {
  const [level, setLevel] = useState(FLASK.level);
  const [tried, setTried] = useState<string>();
  const [settled, setSettled] = useState<"answered" | "shown">();
  /** A file looked at once the question is out of the way. */
  const [looked, setLooked] = useState<string>();
  const [whole, setWhole] = useState(false);
  const narrow = useMediaQuery("(max-width: 760px)");
  const frame = useRef<HTMLDivElement>(null);
  const told = useRef<HTMLDivElement>(null);
  const posthog = usePostHog();
  const { nodes } = map.atlas;
  const node = nodes.get(level)!;
  const answer = nodes.get(FLASK.answer)!;

  /** The map inks a part in once something about it was answered, as it does for a learner. */
  const states = useMemo(() => {
    const inked = settled === "answered" ? new Set(map.atlas.chains[answer.files[0]!]) : none;
    return new Map([...nodes.keys()].map(id => [id, inked.has(id) ? { ...emptyRecord(), state: "started" as const } : emptyRecord()]));
  }, [map, nodes, answer, settled]);
  const shows = useMemo(() => {
    const id = settled ? FLASK.answer : tried;
    return id && level === FLASK.level ? { kind: "box" as const, id } : undefined;
  }, [level, settled, tried]);

  // A phone shows a part of the map. It moves to the answer, not the page.
  useEffect(() => {
    if (!settled || whole || level !== FLASK.level) return;
    const box = frame.current?.querySelector<HTMLElement>(`[data-part="${CSS.escape(FLASK.answer)}"]`);
    if (box) frame.current!.scrollTop += box.getBoundingClientRect().top - frame.current!.getBoundingClientRect().top - 90;
  }, [settled, whole, level]);

  // The button that was pressed is gone, so the answer takes its place for the keyboard and a screen reader.
  useEffect(() => { if (settled) told.current?.focus({ preventScroll: true }); }, [settled]);

  function settle(how: "answered" | "shown") {
    setSettled(how);
    setLevel(FLASK.level);
  }
  function answerWith(id: string) {
    const correct = id === FLASK.answer;
    posthog?.capture("landing_codebase_answered", { correct });
    setTried(id);
    if (correct) settle("answered"); else setLevel(FLASK.level);
  }
  function open(id: string) {
    if (nodes.get(id)!.kind !== "file") { setLevel(id); setLooked(undefined); }
    else if (settled || level !== FLASK.level) setLooked(id);
    else answerWith(id);
  }

  return <>
    <div className="lp-map-note">
      {looked && <p className="lp-map-looked" role="status"><b>{nodes.get(looked)!.name}</b> {nodes.get(looked)!.lines.toLocaleString("en")} lines. <CodeSpans text={nodes.get(looked)!.purpose} /> <a href={appHref(lineAddress(looked))}>Read it</a></p>}
      {settled ? <div className="lp-map-answer" ref={told} tabIndex={-1}>
        <p className="lp-map-said"><KeatingGlyph name={settled === "answered" ? "check" : "bulb"} size={16} /><span>{settled === "answered" ? "Yes." : <>It is <code>{answer.name}</code>.</>} {answer.lines} lines, and eight of its neighbours need it.</span></p>
        <p>The code settles it, not the tutor:</p>
        <ul className="lp-map-proof">{codebase.proof.map(({ path, line, text }) => <li key={path}><a href={appHref(lineAddress(path, line))}><span>{path.slice(FLASK.level.length + 1)}:{line}</span><code>{text}</code></a></li>)}</ul>
        <p className="lp-map-next"><a className="k-button k-accent" href={appHref(FLASK.address)}>Open {FLASK.name}<KeatingGlyph name="right" size={15} /></a></p>
      </div> : <div className="lp-map-question">
        <p className="lp-tutor-question" id="codebase-question">{codebaseQuestion}</p>
        <div role="group" aria-labelledby="codebase-question">{codebaseChoices.map(({ id, name }) => <button key={id} type="button" className="k-button k-line" data-tried={tried === id || undefined} onClick={() => answerWith(id)}>{name}</button>)}</div>
        <p className="lp-map-reply" role="status">{tried ? <CodeSpans text={codebaseReply(map, tried)} /> : narrow ? "Tap a box on the map to answer with it." : "Point at a box to see what leans on it. Click it to answer."}</p>
        <button type="button" className="lp-first-link" onClick={() => settle("shown")}>Show me</button>
      </div>}
    </div>
    <div ref={frame} className="lp-map" data-whole={whole || undefined} onFocus={() => setWhole(true)}>
      <section className="ca" aria-label={`Map of ${FLASK.name}`}>
        <nav className="lp-map-trail" aria-label="Where you are on the map"><ol>{[...map.plate(level).trail, node].map(part => <li key={part.id}>
          {part === node ? <b aria-current="location">{part.name}</b> : <button type="button" onClick={() => open(part.id)}>{part.name}</button>}</li>)}</ol>
          {level !== FLASK.level && <button type="button" onClick={() => open(FLASK.level)}>Back to {FLASK.level}</button>}</nav>
        <MapStage map={map} id={level} states={states} mode="links" stations={[]} read={none} narrow={narrow} open={open} openStop={nothing} chooseLine={nothing}
          shows={shows} start={settled ? FLASK.answer : undefined} />
      </section>
    </div>
    {narrow && !whole && <button type="button" className="lp-first-link lp-map-more" onClick={() => setWhole(true)}>Show the whole map</button>}
  </>;
}
