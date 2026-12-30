/** The equation workbench of the web app while a learner works at it. */
import { DraggableRenderer } from "../../../web/node_modules/dragology/dist-lib/index.js";
import { interactiveShare } from "../../../web/src/components/interactive-replies/InteractiveReplyRenderer.js";
import { EquationWorkbench, presets, validateEquationWorkbench, type EquationWorkbenchConfig } from "../../../web/src/components/interactive-replies/equation/component.js";
import { candidates, txtEq, type Cand, type Eq, type Expr } from "../../../web/src/components/interactive-replies/equation/model.js";
import { changes, Screen, textOf, type Shown } from "./component.js";
import { changed } from "./lessons.js";

type Change = Parameters<typeof changed>[1];
/**
 * `["left.0", 2]` takes the first part of the left side in hand and makes the third of its moves. `menu` counts the
 * moves in the list, `answer` the answers to a question and `line` the lines so far. Texts are buttons.
 */
type Step = [held: string, move: number] | { menu: number } | { answer: number } | { line: number } | "Hint" | "Undo" | "Start over" | "Share";

const isValid = (config: unknown): boolean => {
  try { return validateEquationWorkbench(config).length === 0; } catch { return false; }
};

/** Which of these changes leave settings that can be shown. */
export function accepted(config: unknown, changes: Change[]) {
  if (!isValid(config)) return "The settings themselves are refused.";
  return changes.flatMap((change, index) => isValid(changed(config, change)) ? [index] : []);
}

const parts = (node: Expr): Expr[] => node.kind === "sum" ? node.terms.map(({ expr }) => expr) : node.kind === "prod" ? node.factors : node.kind === "frac" ? [node.num, node.den] : node.kind === "pow" ? [node.base, node.exp] : [];

/** Every node of a line with its place, such as `left.0.1`: the whole first, then its parts. */
function places({ lhs, rhs }: Eq): Map<string, string> {
  const found = new Map<string, string>();
  const visit = (node: Expr, place: string) => {
    if (found.has(node.id)) throw new Error(`${node.id} stands twice in one line.`);
    found.set(node.id, place);
    parts(node).forEach((part, at) => visit(part, `${place}.${at}`));
  };
  visit(lhs, "left");
  if (rhs) visit(rhs, "right");
  return found;
}

export function open(config: EquationWorkbenchConfig) {
  let shared: unknown = null;
  const screen = new Screen(EquationWorkbench, { config, onShare: (summary: any) => { shared = interactiveShare(summary); } }, { DraggableRenderer });
  const canvas = () => screen.one("the canvas", ({ type }) => type === "DraggableRenderer").props;
  const row = (name: string) => screen.all(({ props }) => props.className === name)[0]?.children.filter((part): part is Shown => typeof part !== "string") ?? [];
  const asksSign = () => screen.window.keatingAlgebra.snapshot().flips >= (config.fadeAfter ?? Infinity);
  const menu = () => screen.one("the list of moves", ({ type }) => type === "select");
  const options = () => screen.all(({ type }) => type === "option").filter(({ props }) => props.value !== "");

  /** What each part of the line can be dropped on, by its place, with the line that this would give. */
  const offers = (): { held: string; spot: string; state: any; nodes: string }[] => {
    const { draggable, state } = canvas();
    const drop = (state: any) => ({ state, onDrop: drop, with: () => drop(state), changeGap: () => drop(state) });
    const choice = (targets: any[]) => ({ targets, whenFar: () => choice(targets), withFloating: () => choice(targets) });
    const hand = { fixed: drop, dropTarget: (_: string, state: any) => drop(state), closest: choice };
    const here = places(state);
    const targets = new Map<string, any[]>();
    const collect = (part: any) => {
      if (Array.isArray(part)) return part.forEach(collect);
      if (!part?.props) return;
      if (part.props.dragologyOnDrag) targets.set(part.props.id, part.props.dragologyOnDrag().targets);
      collect(part.props.children);
    };
    screen.inside(() => collect(draggable({ state, d: hand, draggedId: null })));
    const at = (id: string) => here.get(id)!;
    const spot = ({ how }: Cand) => how.type === "place" ? "there"
      : how.type === "merge" ? `on ${at(how.target)} with ${at(how.puff.expr.id)}`
      : how.type === "on-content" ? `over ${at(how.target)}`
      : how.type === "reorder" ? `${how.dir < 0 ? "left" : "right"} past ${how.pass.map(at).join(" ")}`
      : how.type === "left-of" ? `left of ${at(how.edge)}`
      : `${how.zone} ${at(how.target)}`;
    const old = [...here.keys()];
    return [...candidates(state, { askSigns: asksSign() })].flatMap(([held, list]) => {
      const drops = targets.get(held);
      if (!drops) return [];
      const seen = new Set<string>();
      const single = list.filter(({ info }) => !info.group || (!seen.has(info.group) && seen.add(info.group)));
      return single.map((one, index) => {
        const { state } = drops[index].state === undefined ? drops[index] : drops[index];
        const nodes = [...places(state).keys()].map((id) => old.indexOf(id)).map((index) => index < 0 ? "." : index).join(" ");
        return { held: at(held), spot: spot(one), state, nodes };
      });
    });
  };

  let preview = "";
  const step = (step: Step) => {
    shared = null;
    preview = "";
    if (Array.isArray(step)) {
      const [held, move] = step;
      const offer = offers().filter((offer) => offer.held === held)[move];
      if (!offer) return;
      screen.inside(() => { canvas().onDragStatus({ type: "dragging" }); canvas().onDragState(offer.state); });
      preview = screen.words("alg-ghost")[0]!;
      screen.inside(() => { canvas().onDropState(offer.state); canvas().onDragStatus({ type: "idle" }); });
    } else if (typeof step === "string") {
      const button = row("actions alg-actions").find((shown) => textOf(shown) === (step === "Share" ? "Share with Keating" : step));
      if (button) screen.act(button);
    } else if ("menu" in step) {
      const { props } = menu();
      if (step.menu >= options().length) return;
      screen.inside(() => props.onChange({ currentTarget: { value: `${step.menu}` } }));
      screen.press("Apply");
    } else if ("answer" in step) {
      const answer = row("alg-ask-row").filter(({ type }) => type === "button")[step.answer];
      if (answer) screen.act(answer);
    } else {
      const line = screen.all(({ props }) => props.className === "alg-step")[step.line];
      if (line) screen.act(line);
    }
  };

  const look = () => {
    const { line, done, note } = screen.window.keatingAlgebra.snapshot();
    const [question, ...answers] = row("alg-ask-row");
    return {
      line, done, preview, count: screen.words("alg-count")[0],
      guide: screen.words("alg-ghost").join("") || null,
      note: note && note.tone !== "ask" ? { tone: note.tone, head: note.head, body: note.body ?? "" } : null,
      // After a wrong answer the web app writes what was wrong in the place of the question.
      question: question && note.tone === "ask" ? textOf(question) : null, answers: answers.map(textOf),
      lines: screen.all(({ props }) => props.className === "alg-step").map(({ props }) => props["aria-label"]),
      said: textOf(screen.one("the status", ({ props }) => props.role === "status")),
      buttons: row("actions alg-actions").filter(({ props }) => !props.disabled).map(textOf).filter((name) => !name.startsWith("Share")),
      shared,
    };
  };
  return { screen, step, look, offers, menu: () => options().map(textOf) };
}

/** The first line of a workbench: every move that it allows, what the list offers, and the first hint. */
export function moves(config: EquationWorkbenchConfig) {
  const { step, look, offers, menu, screen } = open(config);
  const offered = offers().map(({ held, spot, state, nodes }) => {
    const { label, does, slip } = state.move;
    return [held, spot, label, slip ? `${does} Drop to see what happens.` : does, txtEq(state), nodes].join(" | ");
  });
  const first = { title: textOf(screen.one("the title", ({ type }) => type === "h3")), task: screen.words("alg-goal")[0], line: look().line, offered, menu: menu() };
  step("Hint");
  return { ...first, hint: look().said };
}

/** For each game how the workbench looks and what changes with each step, and what the list offers in the end. */
export function played(config: EquationWorkbenchConfig, games: Step[][]) {
  return games.map((steps) => {
    const { step, look, menu } = open(config);
    const looks = changes(look, steps.map((one) => () => step(one)));
    return { looks, menu: menu() };
  });
}

export const preset = (name: string) => presets[name]!;
