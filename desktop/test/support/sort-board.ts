/** The sort board of the web app while a learner works on it. */
import { DraggableRenderer } from "../../../web/node_modules/dragology/dist-lib/index.js";
import { interactiveShare } from "../../../web/src/components/interactive-replies/InteractiveReplyRenderer.js";
import { presets, SortBoard, validateSortBoard, type SortBoardConfig } from "../../../web/src/components/interactive-replies/sort-board/component.js";
import { changes, Screen, textOf, type Shown } from "./component.js";
import { changed } from "./lessons.js";

type Change = Parameters<typeof changed>[1];
type Board = { z: Record<string, string[]>; u: string[] };
/** An item goes to the tray or to a zone, and there to a place. The other steps are buttons. */
type Step = [item: string, zone: string, at: number] | { doubt: string } | "Undo" | "Check" | "Retry" | "Start over" | "Share";

/** The check stumbles over some values. The web app takes that for a refusal. */
const isValid = (config: unknown): boolean => {
  try { return validateSortBoard(config).length === 0; } catch { return false; }
};

/** Which of these changes leave settings that can be shown. */
export function accepted(config: unknown, changes: Change[]) {
  if (!isValid(config)) return "The settings themselves are refused.";
  return changes.flatMap((change, index) => isValid(changed(config, change)) ? [index] : []);
}

const isA = (kind: string) => ({ type }: Shown) => type === kind;

const board = (screen: Screen) => screen.one("the board", isA("DraggableRenderer")).props;

/** What the web app draws on the board. */
function drawn(screen: Screen): any[] {
  const { draggable, state } = board(screen);
  const hand = { fixed: (board: Board) => board, dropTarget: () => null, closest: (boards: unknown[]) => ({ withFloating: () => ({ withDropTransition: () => boards.filter(Boolean) }) }) };
  return screen.inside(() => draggable({ state, d: hand, draggedId: null })).props.children.flat(2);
}

/** The boards that it offers to a hand that holds an item, one for each place where it can drop it. */
const held = (screen: Screen, id: string): Board[] => drawn(screen).find((part) => part.props["data-sb-item"] === id).props.dragologyOnDrag?.() ?? [];

function open(config: SortBoardConfig) {
  let shared: unknown = null;
  const screen = new Screen(SortBoard, { config, onShare: (summary: any) => { shared = interactiveShare(summary); } }, { DraggableRenderer });
  const items = config.layout === "sequence" ? config.steps : config.layout === "bins" ? config.items : config.parts;
  const rows = () => screen.all(({ type, props }) => type === "li" && !props["data-res"]);
  const field = (id: string, kind: string) => rows()[items.findIndex((item) => item.id === id)]!.children.find((part): part is Shown => typeof part !== "string" && isA(kind)(part))!;

  const step = (step: Step) => {
    shared = null;
    if (typeof step === "string") {
      const button = screen.all(isA("button")).find((shown) => textOf(shown).startsWith(step));
      if (button) screen.act(button);
      return;
    }
    if ("doubt" in step) return screen.act(field(step.doubt, "button"));
    const [id, zone, at] = step;
    const { props, children } = field(id, "select");
    const value = zone === "track" ? `track:${at}` : zone;
    // Inside a group the field knows only the first place. A hand reaches the others.
    if (config.layout === "bins" && at > 0) {
      const wanted = held(screen, id).find(({ z }) => z[zone]?.[at] === id);
      if (wanted && props.value !== value) screen.inside(() => board(screen).onDropState(wanted));
    } else if (!props.disabled && props.value !== value && children.some((option) => typeof option !== "string" && option.props.value === value)) {
      screen.inside(() => props.onChange({ currentTarget: { value } }));
    }
  };
  const look = () => {
    const { z: { tray: _, ...zones }, u } = board(screen).state as Board;
    return {
      count: screen.words("sb-count")[0], hint: screen.words("sb-hint")[0], said: screen.words("sb-sr")[0],
      check: screen.buttons().find(({ name }) => name.startsWith("Check"))?.name ?? null,
      zones, unsure: items.map(({ id }) => id).filter((id) => u.includes(id)), names: rows().map((row) => textOf(row.children[0]!)),
      buttons: screen.buttons().filter(({ name, isOpen }) => isOpen && name !== "Unsure" && name !== "Share with Keating").map(({ name }) => name),
      misses: screen.all(({ type, props }) => type === "li" && props["data-res"]).map(textOf),
      shared,
    };
  };
  return { screen, items, step, look };
}

const trayTitle = (screen: Screen) => drawn(screen).flatMap(({ props }) => [props.children].flat()).find((part) => part?.props?.className === "sb-tray-label").props.children;

/** For each game how the board looks, what changes with each step, and where each item can go in the end. */
export function played(config: SortBoardConfig, games: Step[][]) {
  return games.map((steps) => {
    const { screen, items, step, look } = open(config);
    const tray = trayTitle(screen);
    const looks = changes(look, steps.map((one) => () => step(one)));
    const place = (id: string) => ({ z }: Board) => {
      const [zone, there] = Object.entries(z).find(([, items]) => items.includes(id))!;
      return zone === "tray" ? zone : `${zone} ${there.indexOf(id)}`;
    };
    return { tray, looks, places: items.map(({ id }) => held(screen, id).map(place(id)).join(", ")) };
  });
}

export const preset = (name: string) => presets[name]!;
