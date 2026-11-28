import p5 from "p5";
import { cooling, modelCurve, modelTemperature, temperatureAt, yFraction, type Curve } from "./cooling-model";

export interface CoolingFrame {
  guess: Curve | null;
  revealedAt: number | null;
  minute: number;
  motion: boolean;
}

function palette(node: HTMLElement) {
  const style = getComputedStyle(node);
  return {
    ink: style.getPropertyValue("--ink").trim() || "#20271d",
    model: style.getPropertyValue("--green-deep").trim() || "#176938",
    paper: style.getPropertyValue("--card").trim() || "#faf8ef",
    guide: style.getPropertyValue("--line").trim() || "#9baca0",
  };
}

export function mountCoolingSketch(host: HTMLElement, first: CoolingFrame) {
  let frame = first;
  let colors = palette(host);
  let resize: ResizeObserver | undefined;
  let theme: MutationObserver | undefined;
  let ready = false, disposed = false;

  const instance = new p5(p => {
    p.setup = () => {
      if (disposed) return;
      p.createCanvas(Math.max(1, host.clientWidth), Math.max(1, host.clientHeight));
      function density() {
        const zoom = host.clientWidth ? host.getBoundingClientRect().width / host.clientWidth : 1;
        return Math.max(1, Math.min(3, Math.ceil((window.devicePixelRatio || 1) * zoom - .01)));
      }
      p.pixelDensity(density());
      resize = new ResizeObserver(() => {
        const w = host.clientWidth, h = host.clientHeight;
        if (!w || !h) return;
        const next = density();
        const changed = next !== p.pixelDensity();
        if (changed) p.pixelDensity(next);
        if (w !== p.width || h !== p.height) p.resizeCanvas(w, h);
        else if (changed && !p.isLooping()) void p.redraw();
      });
      resize.observe(host);
      theme = new MutationObserver(() => {
        colors = palette(host);
        if (!p.isLooping()) void p.redraw();
      });
      theme.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-theme", "style"] });
      ready = true;
    };

    p.draw = () => {
      if (disposed) return;
      const { guess, revealedAt, motion, minute } = frame;
      const comparing = revealedAt !== null;
      const progress = comparing && motion ? Math.min(1, (performance.now() - revealedAt) / 700) : 1;
      const progressMinute = cooling.minutes * progress;
      const ctx = p.drawingContext as CanvasRenderingContext2D;
      p.clear();
      p.strokeCap(p.ROUND);
      p.strokeJoin(p.ROUND);

      function trace(curve: Curve, color: string, through: number) {
        p.noFill();
        p.stroke(color);
        p.strokeWeight(2.2);
        p.beginShape();
        for (let i = 0; i < curve.length && i / (curve.length - 1) <= through; i++) {
          p.vertex(i * p.width / (curve.length - 1), yFraction(curve[i]) * p.height);
        }
        p.vertex(p.width * through, yFraction(temperatureAt(curve, through * cooling.minutes)) * p.height);
        p.endShape();
      }

      if (guess) {
        ctx.setLineDash(comparing ? [5, 4] : []);
        trace(guess, colors.ink, 1);
        ctx.setLineDash([]);
      }
      if (comparing && guess) {
        trace(modelCurve, colors.model, progress);
        const probe = progress < 1 ? progressMinute : minute;
        const x = Math.min(p.width - 2, Math.max(2, p.width * probe / cooling.minutes));
        const modelY = yFraction(modelTemperature(probe)) * p.height;
        if (progress === 1) {
          const guessY = yFraction(temperatureAt(guess, probe)) * p.height;
          p.stroke(colors.guide);
          p.strokeWeight(1);
          p.line(x, 0, x, p.height);
          p.stroke(colors.ink);
          p.strokeWeight(1.7);
          p.fill(colors.paper);
          p.quad(x, guessY-4, x+4, guessY, x, guessY+4, x-4, guessY);
        }
        p.fill(colors.model);
        p.stroke(colors.paper);
        p.strokeWeight(1.5);
        p.circle(x, modelY, 8);
      }
      host.dataset.ready = "true";
      if (!comparing || progress >= 1) p.noLoop();
    };
  }, host);

  return {
    update(next: CoolingFrame) {
      frame = next;
      if (ready && !instance.isLooping()) instance.loop();
    },
    remove() {
      disposed = true;
      resize?.disconnect();
      theme?.disconnect();
      instance.remove();
      delete host.dataset.ready;
    },
  };
}
