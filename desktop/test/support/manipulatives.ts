/** A model to count with in the web app while a learner works on it. */
import * as React from "../../../web/node_modules/react/index.js";
import type { UiManipulativeNode } from "../../../packages/learner-contracts/src/manipulatives.js";
import { ManipulativeRenderer } from "../../../web/src/components/manipulatives/ManipulativeRenderer.js";
import { MarkdownBlock } from "../../../web/src/components/MarkdownBlock.js";
import { KeatingGlyph } from "../../../web/src/design-system/glyphs/KeatingGlyph.js";
import { manipulativeStateKey } from "../../../web/src/keating/openui/manipulative-state.js";
import { changes, Screen, textOf, type Shown } from "./component.js";

/** The name of a button, or a key for the point on a number line. A space keeps its name when it is filled. */
type Step = string | { key: string };

const DOCUMENT = "lesson";

/** What is on the page and what is kept, and what changes with each step. */
export function counting(node: UiManipulativeNode, steps: Step[]) {
  let shared: unknown = null;
  const shelf = new Map<string, string>();
  const storage = { getItem: (key: string) => shelf.get(key) ?? null, setItem: (key: string, value: string) => { shelf.set(key, value); } };
  /** Keeps what is shared, as a lesson does. */
  function Lesson() {
    const [receipt, setReceipt] = (React as any).useState();
    const onAction = ({ intent, humanFriendlyMessage }: any) => {
      shared = { intent, sentence: humanFriendlyMessage };
      setReceipt({ state: "completed", action: intent });
      return true;
    };
    return { type: ManipulativeRenderer, props: { node, documentId: DOCUMENT, storage, receipt, onAction } };
  }
  const screen = new Screen(Lesson, {}, { KeatingGlyph, MarkdownBlock });
  const nameOf = (button: Shown): string => button.props["aria-label"] ?? textOf(button);
  const isNamed = (button: Shown, name: string) => [name, `${name}, filled`].includes(nameOf(button)) || nameOf(button).startsWith(`${name}, counted as `);
  const step = (step: Step) => {
    shared = null;
    if (typeof step !== "string") {
      const slider = screen.one("the point", ({ props }) => props.role === "slider");
      return screen.inside(() => slider.props.onKeyDown({ key: step.key, preventDefault() {} }));
    }
    screen.act(screen.one(`the button ${step}`, (shown) => shown.type === "button" && isNamed(shown, step)));
  };
  const look = () => {
    const kept = shelf.get(manipulativeStateKey(DOCUMENT, node.id));
    const buttons = screen.all(({ type }) => type === "button");
    return {
      state: kept ? JSON.parse(kept).state : null,
      parts: screen.all(({ type, props }) => ["group", "img"].includes(props.role) && !["Hour hand", "Minute hand"].includes(props["aria-label"]) || ["figure", "section"].includes(type) && !props["data-manipulative"]).map(({ props }) => props["aria-label"]),
      point: screen.all(({ props }) => props.role === "slider").map(({ props }) => props["aria-valuetext"])[0] ?? null,
      count: screen.all(({ props }) => props.role === "status" && /manip__count|manip-place__total/u.test(props.className)).map(textOf)[0] ?? null,
      cells: buttons.filter(({ props }) => props["aria-pressed"] !== undefined).map((button) => (button.props["aria-pressed"] ? "+" : "-") + nameOf(button)),
      closed: buttons.filter(({ props }) => props.disabled).map(nameOf),
      shared,
    };
  };
  return changes(look, steps.map((name) => () => step(name)));
}
