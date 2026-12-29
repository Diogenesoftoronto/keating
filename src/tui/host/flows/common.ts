/**
 * Helpers shared by the OpenTUI host flows: choosing one or several of a list
 * of things, recalling a card, the "busy" refusal notice, the idle-status
 * restore every flow ends with, the Pi command refresh, and the Markdown fence
 * used for source-only previews.
 */
import type { ComposerCommand } from "../../composer.js";
import type { CardSrsState, SrsRating } from "../../learner-contracts.js";
import { overlayOptionRow } from "../../overlay.js";
import { REVIEW_RATINGS, ratingRows } from "../../review.js";
import type { SacredMenuRow } from "../../sacred-menu.js";
import { PI_UI_ACTION_COMMAND } from "../../ui/rpc-action-transport.js";
import type { HostContext } from "../context.js";
import type { DialogChoice, SelectPresentationOptions, TuiDialogs } from "../dialogs.js";

export type CommonDeps = Pick<HostContext, "state" | "view" | "dialogs">;

/** Let the learner choose one of `items`, each listed as `show` says. Resolves with the item, or undefined when cancelled. */
export async function chooseFrom<T>(
  { presentSelect }: HostContext["dialogs"],
  title: string,
  items: readonly T[],
  show: (item: T, index: number) => DialogChoice,
  presentation: Omit<SelectPresentationOptions, "rows"> = {},
): Promise<T | undefined> {
  const choices = items.map(show);
  const options = choices.map(({ option }) => option);
  const chosen = await presentSelect(title, options, { ...presentation, rows: new Map(choices.map(({ option, row }) => [option, row])) });
  return chosen === undefined ? undefined : items[options.indexOf(chosen)];
}

/** What the row under several options resolves with; no option is called this. */
const DONE = "\0done";

/** Let the learner mark options and take marks back, all in one dialog. Resolves with at least one, in the order given, or undefined when cancelled. */
export async function chooseSeveral(
  { presentSelect }: Pick<TuiDialogs, "presentSelect">,
  title: string,
  options: readonly string[],
  signal?: AbortSignal,
): Promise<string[] | undefined> {
  const marked = new Set<string>();
  const rows = () => new Map<string, SacredMenuRow>([
    ...options.map((option) => [option, { ...overlayOptionRow(option), current: marked.has(option) }] as const),
    [DONE, { label: "Done", ink: "accent", hint: marked.size > 0 ? `${marked.size} chosen` : "choose at least one" }],
  ]);
  const answer = await presentSelect(title, [...options, DONE], {
    message: "Choose every one that fits. Choosing it again takes it back.", rows: rows(), signal,
    async keepOpen(option) {
      if (option === DONE && marked.size > 0) return undefined;
      if (option !== DONE && !marked.delete(option)) marked.add(option);
      return rows();
    },
  });
  return answer === undefined ? undefined : options.filter((option) => marked.has(option));
}

const REVEAL = "Reveal answer";
const STOP = "Stop here";

/** How well a card came to mind, and when its answer was shown. */
export interface CardRecall {
  readonly rating: SrsRating;
  readonly at: string;
}

/**
 * One card: its front, which is in `title`, until the learner asks for the
 * back; then the back with the ratings under it. Resolves with nothing when
 * they stop at either.
 */
export async function recallCard(
  { presentSelect }: Pick<TuiDialogs, "presentSelect">,
  title: string,
  back: string,
  srs?: CardSrsState,
): Promise<CardRecall | undefined> {
  const reveal = await presentSelect(title, [REVEAL, STOP], { descriptions: new Map([[REVEAL, "once you have said it to yourself"]]) });
  if (reveal !== REVEAL) return undefined;
  const at = new Date().toISOString();
  const chosen = await presentSelect(title, [...REVIEW_RATINGS, STOP], { message: back, rows: ratingRows(srs, at), selected: "2 · Good" });
  const rating = REVIEW_RATINGS.findIndex((option) => option === chosen);
  return rating < 0 ? undefined : { rating: rating as SrsRating, at };
}

/**
 * Tell the learner a surface cannot open while a response streams.
 * Returns true when the caller must stop.
 */
export function busySurfaceNotice(deps: Pick<HostContext, "state" | "view">, surfaceName: string): boolean {
  if (!deps.state.busy) return false;
  deps.view.appendEntry({
    id: `${surfaceName.toLowerCase()}-busy-${Date.now()}`,
    kind: "notice",
    title: `${surfaceName} unavailable while responding`,
    body: `Stop the active response with Ctrl+X, then open ${surfaceName} again. Your conversation remains saved.`,
  });
  return true;
}

/**
 * Wait for a tutor that is still starting before opening something that needs
 * it. Resolves false when the learner has gone on to something else by then,
 * so that no dialog opens under their hands.
 */
export async function tutorIsUp(deps: CommonDeps & Pick<HostContext, "client">, surfaceName: string): Promise<boolean> {
  const { client, dialogs, state, view } = deps;
  if (!state.starting) return true;
  const draft = view.composer.value;
  view.status.content = `${surfaceName} opens once the tutor is up…`;
  // Whatever is asked of the client early is answered when it can be; a start that failed ends the host.
  await client.getState().catch(() => {});
  return !state.settled && !state.busy && !dialogs.isOpen() && view.composer.value === draft;
}

/** Put the idle hints back unless a response, another dialog or something still to be read owns the status line. */
export function restoreIdleStatus({ dialogs, state, view }: CommonDeps): void {
  if (!state.busy && !dialogs.isOpen() && !view.readsAside()) view.status.content = view.idleStatus();
}

/**
 * Re-read Pi's slash commands for composer hints; failures leave the list
 * empty. The command document actions travel by is not one a learner types.
 */
export async function refreshKnownPiCommands(deps: Pick<HostContext, "state" | "client">): Promise<void> {
  try {
    const commands = (await deps.client.getCommands?.() ?? []).filter((command) => command.name.replace(/^\//, "") !== PI_UI_ACTION_COMMAND);
    deps.state.knownPiCommands = commands.map((command): ComposerCommand => ({
      name: command.name,
      ...(command.description ? { description: command.description } : {}),
      ...(command.source ? { source: command.source } : {}),
    }));
  } catch {
    deps.state.knownPiCommands = [];
  }
}

/** A fenced block that cannot be closed early by backticks inside `source`. */
export function sourceBlock(label: string, source: string): string {
  const longest = Math.max(2, ...Array.from(source.matchAll(/`+/g), (match) => match[0].length));
  const fence = "`".repeat(longest + 1);
  return `Source-only preview (${label}); terminal did not execute it.\n\n${fence}\n${source}\n${fence}`;
}
