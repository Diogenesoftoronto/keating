export const cooling = { start: 80, end: 35, room: 20, minutes: 20, sampleCount: 41 } as const;
export type Curve = readonly number[];
export type Shape = "Early" | "Evenly" | "Late";

const last = cooling.sampleCount - 1;
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const atSamples = (at: (fraction: number) => number) => Array.from({ length: cooling.sampleCount }, (_, i) => at(i / last));

// Newton cooling with a constant ambient temperature and a rate set by the two givens.
export function modelTemperature(minute: number): number {
  const excessRatio = (cooling.end - cooling.room) / (cooling.start - cooling.room);
  return cooling.room + (cooling.start - cooling.room) * excessRatio ** (minute / cooling.minutes);
}
export const modelCurve = atSamples(t => modelTemperature(t * cooling.minutes));

export function presetCurve(shape: Shape): Curve {
  return atSamples(t => {
    const progress = shape === "Early" ? 1 - (1 - t) ** 2 : shape === "Late" ? t ** 2 : t;
    return cooling.start + progress * (cooling.end - cooling.start);
  });
}

export interface PenPoint { sample: number; temp: number }
export function penPoint(xFraction: number, yFraction: number): PenPoint {
  return {
    sample: Math.round(clamp(xFraction, 0, 1) * last),
    temp: cooling.start - clamp(yFraction, 0, 1) * (cooling.start - cooling.room),
  };
}

// A tap places a single control point. A continuous or backward stroke replaces
// every interval it traverses. The start and finish remain the given temperatures.
export function addPenPoint(points: Map<number, number>, next: PenPoint, prev?: PenPoint): void {
  if (prev && prev.sample !== next.sample) {
    const direction = Math.sign(next.sample - prev.sample);
    for (let i = prev.sample + direction; i !== next.sample; i += direction) {
      const t = (i - prev.sample) / (next.sample - prev.sample);
      if (i > 0 && i < last) points.set(i, prev.temp + (next.temp - prev.temp) * t);
    }
  }
  if (next.sample > 0 && next.sample < last) points.set(next.sample, next.temp);
}

export function drawnCurve(points: ReadonlyMap<number, number>): Curve {
  const result: number[] = [cooling.start];
  let startIndex = 0, startTemp: number = cooling.start;
  for (let i = 1; i <= last; i++) {
    const end = i === last ? cooling.end : points.get(i);
    if (end === undefined) continue;
    for (let j = startIndex + 1; j <= i; j++) {
      result[j] = startTemp + (end - startTemp) * (j - startIndex) / (i - startIndex);
    }
    startIndex = i;
    startTemp = end;
  }
  return result;
}

export function temperatureAt(curve: Curve, minute: number): number {
  const index = clamp(minute / cooling.minutes, 0, 1) * last;
  const floor = Math.floor(index);
  return curve[floor] + (curve[Math.min(floor + 1, last)] - curve[floor]) * (index - floor);
}

export function yFraction(temp: number): number { return (cooling.start - temp) / (cooling.start - cooling.room); }
export function degrees(value: number): string { return `${Math.round(value * 10) / 10}°C`; }

export function comparePrediction(curve: Curve) {
  const middle = temperatureAt(curve, 10);
  const early = cooling.start - middle;
  const late = middle - cooling.end;
  const rising = curve.findIndex((value, i) => i > 0 && value - curve[i - 1] > .5);
  const finding = `You drew ${degrees(middle)} at 10 min. The model reaches 50°C, losing 30°C in the first half and 15°C in the second.`;
  let question = "What makes the first ten minutes steeper as the cup cools toward room temperature?";
  if (rising !== -1) question = `Your line rises near minute ${rising * cooling.minutes / last}. What could add heat to the cup there?`;
  else if (Math.abs(early - late) < 1) question = "Your two halves lose about the same amount. Which half starts farther from room temperature?";
  else if (early < late) question = "You drew the bigger drop late. When is the gap between the cup and the room widest?";
  else if (middle < 49) question = "Your early drop is steeper. What would a more insulating cup change about that slope?";
  return { finding, question };
}
