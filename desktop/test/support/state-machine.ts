/** The state machine of the web app while a learner works on it. */
import { DraggableRenderer } from "../../../web/node_modules/dragology/dist-lib/index.js";
import { interactiveShare } from "../../../web/src/components/interactive-replies/InteractiveReplyRenderer.js";
import { presets, StateMachineBuilder, validateStateMachine, type StateMachineConfig } from "../../../web/src/components/interactive-replies/state-machine/component.js";
import { changes, Screen, textOf, type Shown } from "./component.js";
import { changed } from "./lessons.js";

type Change = Parameters<typeof changed>[1];
/**
 * What a hand drops, and where: `["state:a", "state:b"]`, `["event:go", "arrow:a>b"]`, `["transition:2", "shelf"]` or
 * `["marker", "state:b"]`. Transitions go by their places. Texts are buttons, and `Wait` lets the page go on by itself.
 */
type Step = [held: string, target: string] | { add: [from: string, event: string, to: string] } | { show: number } | "Check" | "Wait" | "Skip" | "Next input" | "Stuck" | "Undo" | "Start over" | "Share";

const isValid = (config: unknown): boolean => {
  try { return validateStateMachine(config).length === 0; } catch { return false; }
};

/** Which of these changes leave settings that can be shown. */
export function accepted(config: unknown, changes: Change[]) {
  if (!isValid(config)) return "The settings themselves are refused.";
  return changes.flatMap((change, index) => isValid(changed(config, change)) ? [index] : []);
}

export function open(config: StateMachineConfig, width?: number) {
  let shared: unknown = null;
  const screen = new Screen(StateMachineBuilder, { config, onShare: (summary: any) => { shared = interactiveShare(summary); } }, { DraggableRenderer }, width);
  const hasClass = (name: string) => ({ props }: Shown) => String(props.className ?? "").split(" ").includes(name);
  const canvas = () => screen.one("the canvas", ({ type }) => type === "DraggableRenderer").props;
  const snapshot = () => screen.window.keatingStateMachine.snapshot();
  const actions = () => screen.one("the buttons", hasClass("sm-actions")).children.filter((part): part is Shown => typeof part !== "string");

  /** Everything that lies on the canvas, by what can be done with it. */
  const drawn = () => {
    const { draggable, state } = canvas();
    const choice = (states: any[]) => ({ states, withFloating: () => choice(states), whenFar: () => choice(states), withDropTransition: () => choice(states) });
    const hand = { closest: (states: any[]) => choice(states), vary: () => choice([]), fixed: () => choice([]) };
    const parts: { props: any; children: any[] }[] = [];
    const collect = (part: any) => {
      if (Array.isArray(part)) return part.forEach(collect);
      if (!part?.props) return;
      const children = [part.props.children].flat(9).filter((child) => child?.props);
      parts.push({ props: part.props, children });
      children.forEach(collect);
    };
    screen.inside(() => collect(draggable({ state, d: hand, draggedId: null })));
    return parts;
  };
  const place = (id: string) => config.states.findIndex((state) => state.id === id);
  const chips = (parts = drawn()) => {
    const found = parts.filter(({ props }) => props["data-sm-chip"]);
    return snapshot().transitions.map(({ event, from, to }: any) => found.find(({ props }) => props["data-sm-chip"] === `${from}>${event}>${to}`)!);
  };
  /** What can be taken in hand, with the changes that dropping it would make. */
  const offers = (): [string, string, any][] => {
    const parts = drawn();
    const there = chips(parts);
    const held = ({ props }: any) => props["data-sm-grab"] ? `state:${props["data-sm-grab"]}` : props["data-sm-token"] ? `event:${props["data-sm-token"]}`
      : props["data-sm-marker"] ? "marker" : props["data-sm-chip"] ? `transition:${there.findIndex((chip: any) => chip.props["data-sm-chip"] === props["data-sm-chip"])}` : undefined;
    const target = ({ kind, to, key }: any) => kind === "chipShelf" ? "shelf" : key ? `arrow:${key.split("-").map((at: string) => config.states[Number(at)]!.id).join(">")}` : `state:${to}`;
    return parts.flatMap((part) => {
      const name = held(part);
      const states = name === undefined || !part.props.dragologyOnDrag ? [] : screen.inside(() => part.props.dragologyOnDrag()).states;
      return states.map((state: any) => [name, target(state.intent), state]);
    });
  };

  let preview = "";
  const step = (step: Step) => {
    shared = null;
    preview = "";
    if (step === "Wait") screen.wait();
    else if (Array.isArray(step)) {
      const state = offers().find(([held, target]) => held === step[0] && target === step[1])?.[2];
      if (!state) return;
      const { onDragStatus, onDragState } = canvas();
      screen.inside(() => { onDragStatus({ type: "dragging" }); onDragState(state); });
      preview = screen.words("sm-dragline")[0]!;
      screen.inside(() => canvas().onDropState(state));
    } else if (typeof step === "string") {
      const names = step === "Check" ? ["Run and check", "Run the inputs"] : step === "Share" ? ["Share with Keating"] : [step];
      const button = actions().find((shown) => names.includes(textOf(shown)) || (step === "Stuck" && textOf(shown).startsWith("No ")));
      if (button) screen.act(button);
    } else if ("show" in step) {
      const line = screen.all(hasClass("sm-run-btn"))[step.show];
      if (line) screen.act(line);
    } else {
      ["From state", "Event", "To state"].forEach((name, at) => screen.choose(name, step.add[at]!));
      screen.press("Add transition");
    }
  };

  const look = () => {
    const [hint] = screen.all(hasClass("sm-instruction"));
    const { transitions } = snapshot();
    const parts = drawn();
    const there = chips(parts);
    const flagged = (flag: string) => parts.filter(({ props }) => props["data-sm-state"] && props.className.split(" ").includes(flag)).map(({ props }) => props["data-sm-state"]);
    const lines = screen.all(hasClass("sm-runs")).flatMap(({ children }) => children as Shown[]);
    return {
      count: screen.words("sm-count")[0], hint: textOf(hint!), tone: hint!.props.className.split("is-")[1], preview,
      said: textOf(screen.one("the status", ({ props }) => props.role === "status")), pause: screen.pause === undefined ? null : Math.floor(screen.pause),
      transitions: transitions.map(({ event, from, to }: any) => `${from} ${event ?? "?"} ${to}`),
      lines: lines.map((line, at) => `${/is-(ok|bad)/u.exec(line.props.className)?.[1] ?? "open"}${line.props.className.includes("is-now") ? " now" : ""}: ${screen.words("sm-run-out")[at]}`),
      at: flagged("is-current"), trouble: flagged("is-issue"), reached: flagged("is-verified"),
      wrong: there.flatMap(({ props }: any, at: number) => props.className.includes("is-bad") ? [at] : []),
      steps: there.flatMap(({ children }: any, at: number) => children.filter(({ props }: any) => props.className === "sm-step").map(({ props }: any) => `${props.children[1].props.children}: ${at}`)).sort(),
      buttons: actions().map(textOf).filter((name) => name !== "Share with Keating" && name !== "Shared"),
      shared,
    };
  };
  /** The arrows, with their transitions in the order in which they stand on them. */
  const arrows = () => {
    const { transitions } = snapshot();
    const found: Record<string, number[]> = {};
    for (const { props } of drawn()) {
      if (!props["data-sm-chip"]) continue;
      const [from, event, to] = props["data-sm-chip"].split(">");
      (found[`${from}>${to}`] ??= []).push(transitions.findIndex((one: any) => one.from === from && `${one.event}` === event && one.to === to));
    }
    return Object.entries(found).map(([arrow, places]) => `${arrow}: [${places.join(", ")}]`);
  };
  /** Lets go of a state somewhere in between. */
  const move = (id: string, x: number, y: number) => {
    const { pos } = canvas().state;
    screen.inside(() => canvas().onDropState({ pos: { ...pos, [id]: { x, y } } }));
  };
  /** Where everything stands, by its middle, in hundredths of a pixel. */
  const places = () => {
    const parts = drawn();
    const { pos, width, height } = snapshot();
    const round = (value: unknown) => Math.round(Number(value) * 100) / 100;
    const spot = (props: any) => props.transform.match(/-?[\d.]+(e-?\d+)?/gu).slice(0, 2).map(round);
    const numbers = (path: string) => path.match(/-?[\d.]+(e-?\d+)?/gu)!.map(round);
    const having = (name: string) => parts.filter(({ props }) => String(props.className ?? "").split(" ").includes(name));
    const wide = ({ props, children }: any) => [...spot(props), round(children[0].props.width)];
    const [face] = having("sm-node-face");
    return {
      size: [width, height], state: [face!.props.width, face!.props.height].map(round), top: numbers(having("sm-shelf-line")[0]!.props.d)[1]! + (config.mode === "trace" ? 2 : 4),
      shelf: having("sm-token").map(wide), states: config.states.map(({ id }) => [pos[id].x, pos[id].y].map(round)),
      names: having("sm-node").map(({ children }) => children.filter(({ props }) => props.className === "sm-node-text").map(({ props }) => [props.children, props.fontSize])),
      arrows: having("sm-edge").map(({ children }) => numbers(children[1].props.d)), chips: chips(parts).map(wide),
    };
  };
  return { screen, step, look, arrows, move, places, offers: () => offers().map(([held, target]) => [held, target] as [string, string]) };
}

/** Where everything stands on a canvas of this width, and after each of these steps. */
export function laid(config: StateMachineConfig, width: number, steps: ({ drop: [string, string] } | { move: [string, number, number] } | { width: number } | "Tidy layout")[]) {
  const { screen, step, move, places } = open(config, width);
  return changes(places, steps.map((one) => () => {
    if (typeof one === "string") screen.press(one);
    else if ("drop" in one) step(one.drop);
    else if ("move" in one) move(...one.move);
    else screen.resize(one.width);
  }));
}

/** For each game how the machine looks, what changes with each step, and what can be dropped where in the end. */
export function played(config: StateMachineConfig, games: Step[][]) {
  return games.map((steps) => {
    const { step, look, arrows, offers } = open(config);
    const looks = changes(look, steps.map((one) => () => step(one)));
    const found: Record<string, string[]> = {};
    for (const [held, target] of offers()) (found[held] ??= []).push(target);
    return { looks, arrows: arrows(), offers: found };
  });
}

export const preset = (name: string) => presets[name]!;
