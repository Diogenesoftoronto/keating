import { useEffect, useId, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import { useMotionAllowed } from "../design-system/motion";
import {
  addPenPoint, comparePrediction, cooling, degrees, drawnCurve, modelCurve, modelTemperature,
  penPoint, presetCurve, temperatureAt, yFraction, type Curve, type PenPoint, type Shape,
} from "./cooling-model";
import type { CoolingFrame, mountCoolingSketch } from "./cooling-sketch";
import "./cooling-prediction.css";

const shapes: Shape[] = ["Early", "Evenly", "Late"];
const checkpoints = [5, 10, 15];
const straight = presetCurve("Evenly");

// A clipped band keeps the drawing and comparison visible while p5 loads or if its chunk fails.
function lineBand(curve: Curve): string {
  const edge = (i: number, offset: number) =>
    `${100 * i / (curve.length - 1)}% ${100 * yFraction(curve[i]) + offset}%`;
  return `polygon(${[...curve.map((_, i) => edge(i, -.72)), ...curve.map((_, i) => edge(curve.length - i - 1, .72))].join(",")})`;
}
const modelBand = lineBand(modelCurve);

export function CoolingPrediction({ onContinue }: { onContinue: (draft: string) => void }) {
  const [guess, setGuess] = useState<Curve | null>(null);
  const [shape, setShape] = useState<Shape | null>(null);
  const [revealedAt, setRevealed] = useState<number | null>(null);
  const [minute, setMinute] = useState(10);
  const [activated, setActivated] = useState(false);
  const motion = useMotionAllowed();
  const help = useId();
  const probeId = useId();
  const host = useRef<HTMLDivElement>(null);
  const midpoint = useRef<HTMLInputElement>(null);
  const sketch = useRef<ReturnType<typeof mountCoolingSketch> | undefined>(undefined);
  const pen = useRef<{ id: number; points: Map<number, number>; prev?: PenPoint } | undefined>(undefined);
  const latest = useRef<CoolingFrame>({ guess, revealedAt, motion, minute });
  const revealed = revealedAt !== null;
  const feedback = guess && revealed ? comparePrediction(guess) : null;

  useEffect(() => {
    latest.current = { guess, revealedAt, motion, minute };
    sketch.current?.update(latest.current);
  }, [guess, revealedAt, motion, minute]);

  useEffect(() => {
    const node = host.current;
    if (!activated || !node) return;
    let disposed = false;
    void import("./cooling-sketch").then(({ mountCoolingSketch }) => {
      if (!disposed) sketch.current = mountCoolingSketch(node, latest.current);
    }).catch(() => { if (!disposed) delete node.dataset.ready; });
    return () => { disposed = true; sketch.current?.remove(); sketch.current = undefined; };
  }, [activated]);

  function choose(next: Shape) {
    setActivated(true);
    setShape(next);
    setGuess(presetCurve(next));
  }
  function draw(event: PointerEvent<HTMLDivElement>) {
    const active = pen.current;
    if (!active || active.id !== event.pointerId) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const pt = penPoint((event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height);
    addPenPoint(active.points, pt, active.prev);
    active.prev = pt;
    if (active.points.size) setGuess(drawnCurve(active.points));
  }
  function begin(event: PointerEvent<HTMLDivElement>) {
    if (revealed || !event.isPrimary || event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    pen.current = { id: event.pointerId, points: new Map() };
    setShape(null);
    setActivated(true);
    draw(event);
  }
  function end(event: PointerEvent<HTMLDivElement>) {
    if (pen.current?.id !== event.pointerId) return;
    if (event.type === "pointerup") draw(event);
    pen.current = undefined;
  }
  function adjustPoint(at: number, value: number) {
    const current = guess ?? straight;
    const delta = value - temperatureAt(current, at);
    // Move neighboring segments while the adjacent five-minute anchors hold.
    const adjusted = current.map((temp, i) => {
      const t = i * cooling.minutes / (current.length - 1);
      return Math.max(cooling.room, Math.min(cooling.start, temp + delta * Math.max(0, 1 - Math.abs(t - at) / 5)));
    });
    setActivated(true);
    setShape(null);
    setGuess(adjusted);
  }
  function compare() {
    if (!guess) return;
    if (revealed) {
      setRevealed(null);
      requestAnimationFrame(() => midpoint.current?.focus({ preventScroll: true }));
    } else {
      setMinute(10);
      setRevealed(performance.now());
    }
  }
  function continuePrediction() {
    if (!guess || !feedback) return;
    const checkpointsText = checkpoints.map(t => `${degrees(temperatureAt(guess, t))} at ${t} min`).join(", ");
    onContinue(`I sketched a coffee cooling from 80°C to 35°C over 20 minutes in a constant 20°C room. My predictions were ${checkpointsText}. Newton’s model gives 50°C at 10 minutes. Help me think this through. ${feedback.question}`);
  }

  return <div className="cooling-prediction" data-revealed={revealed}>
    <p className="cooling-givens">Start at <b>80°C</b> and finish at <b>35°C</b> in <b>20 minutes.</b> The room stays at 20°C.</p>
    <figure className="cooling-chart" aria-label="Predicted coffee temperature over twenty minutes">
      <div className="cooling-axis-title">Coffee (°C)</div>
      <div className="cooling-plot">
        <div className="cooling-y-ticks" aria-hidden="true">{[80,60,40,20].map(t =>
          <span key={t} style={{ top: `${100*yFraction(t)}%` }}>{t}</span>)}</div>
        <div className="cooling-board" data-has-guess={!!guess} onPointerDown={begin} onPointerMove={draw}
          onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}>
          <div className="cooling-grid" aria-hidden="true" />
          <div className="cooling-fallback" aria-hidden="true">
            {guess && <i className="cooling-guess-line" style={{ clipPath: lineBand(guess) }} />}
            {revealed && <><i className="cooling-model-line" style={{ clipPath: modelBand }} />
              <i className="cooling-probe" style={{ left: `${minute / cooling.minutes * 100}%` }} />
            </>}
          </div>
          <div className="cooling-sketch" ref={host} aria-hidden="true" />
          <i aria-hidden="true" className="cooling-dot cooling-start" /><i aria-hidden="true" className="cooling-dot cooling-finish" />
          {!guess && <span className="cooling-draw-note" aria-hidden="true">Draw your curve</span>}
          {revealed && guess ? <input id={probeId} className="cooling-probe-range" type="range" min="0" max={cooling.minutes} value={minute}
            aria-label="Minute to compare" aria-valuetext={`${minute} min, your sketch ${degrees(temperatureAt(guess, minute))}, model ${degrees(modelTemperature(minute))}`}
            onChange={e => setMinute(e.currentTarget.valueAsNumber)} /> : checkpoints.map(t => {
            const temp = temperatureAt(guess ?? straight, t);
            return <label key={t} className="cooling-key-point"
              style={{ left: `${100*t/cooling.minutes}%`, top: `${100*yFraction(temp)}%` } as CSSProperties}>
              <input ref={t === 10 ? midpoint : undefined} type="range" min={cooling.room} max={cooling.start} step=".5"
                aria-label={`Predicted temperature at ${t} minutes`} aria-describedby={help} aria-valuetext={degrees(temp)}
                value={Math.round(temp * 2)/2} onChange={e => adjustPoint(t, e.currentTarget.valueAsNumber)} />
              <span>{t} min · {degrees(temp)}</span>
            </label>;
          })}
        </div>
        <div className="cooling-x-ticks" aria-hidden="true">{[0,5,10,15,20].map(t =>
          <span key={t} style={{ left: `${100*t/cooling.minutes}%` }}>{t}</span>)}</div>
      </div>
      <figcaption className="cooling-time-title">Time (min)</figcaption>
    </figure>
    <p id={help} className="lp-sr">Use the arrow keys to adjust the temperatures at five, ten, and fifteen minutes, or choose a curve shape.</p>
    {revealed && guess ? <div className="cooling-readout" aria-live="off">
      <label htmlFor={probeId}>Compare at <b>{minute} min</b> <span aria-hidden="true">↔</span></label><span className="cooling-key cooling-key--guess">You {degrees(temperatureAt(guess, minute))}</span>
      <span className="cooling-key cooling-key--model">Model {degrees(modelTemperature(minute))}</span>
    </div> : <div className="cooling-shapes" role="group" aria-label="Choose when it cools fastest">
      <span>Or choose</span>{shapes.map(s => <button type="button" key={s} aria-pressed={shape === s} onClick={() => choose(s)}>{s}</button>)}
    </div>}
    <div className="cooling-feedback" role="status" aria-atomic="true">{feedback && <><p>{feedback.finding}</p><p>{feedback.question}</p></>}</div>
    <div className="cooling-actions">
      <button type="button" className="k-button k-accent" disabled={!guess} onClick={compare}>{revealed ? "Try again" : "Compare my curve"}</button>
      {revealed && <button type="button" className="cooling-continue" onClick={continuePrediction}>Explore my prediction <span aria-hidden="true">→</span></button>}
    </div>
    {revealed && <details className="cooling-assumptions"><summary>About this cooling model</summary>
      <p>For this example, Newton’s law of cooling halves the gap above room temperature every ten minutes. That rate fits the two given temperatures. A different cup or room changes the curve.</p>
    </details>}
  </div>;
}
