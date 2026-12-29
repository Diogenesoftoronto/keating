/**
 * Modal overlays for the OpenTUI host: a list to choose from and something to
 * write. `createTuiDialogs` owns their lifecycle (build, abort-signal wiring,
 * full teardown) and returns focus to the area that was focused when the first
 * one opened. A dialog that opens while another is up lies over it; only the
 * topmost takes keys, and the one beneath takes them back when it closes.
 * Opening and closing are reported through callbacks, so the key reducer never
 * sees renderables.
 */
import {
  BoxRenderable,
  CliRenderEvents,
  InputRenderable,
  InputRenderableEvents,
  SelectRenderableEvents,
  TextRenderable,
  type CliRenderer,
  type Renderable,
} from "@opentui/core";
import type { MotionScheduler } from "../motion/scheduler.js";
import {
  OVERLAY_FRAME,
  overlayBox,
  overlayHotkeys,
  overlayOptionRow,
  overlayTitle,
  type OverlayBox,
  type OverlayDesk,
  type OverlayNeeds,
  type OverlayTitle,
} from "../overlay.js";
import { PAGE_GLYPH, PAGE_WORDS } from "../page.js";
import { filterSearchOptions } from "../search.js";
import { SacredMenuRenderable, menuHeight, menuLines, menuOption, menuWidth, type SacredMenuRow } from "../sacred-menu.js";
import { asciiText, sacredTextWidth, sacredTruncateText, sacredWrapText } from "../sacred.js";
import { DialogFrame } from "./dialog-frame.js";
import type { TuiFocusArea } from "./interaction.js";
import { GrowingInput, writingStyle, type LineBreaks } from "./growing-input.js";
import { createScrollBox } from "./scroll-box.js";
import { chromeText, type TuiTheme } from "./theme.js";
import type { HostComposer, HostStatusLine } from "./view.js";

/** One thing to choose: the text the dialog resolves with, and how it is listed. */
export interface DialogChoice {
  readonly option: string;
  readonly row: SacredMenuRow;
}

export interface SelectPresentationOptions {
  /** "list" leaves the filter out however many options there are; "filter" always offers it. */
  initialFocus?: "filter" | "list";
  /** Supporting words per option, for options that are plain strings. */
  descriptions?: ReadonlyMap<string, string>;
  /** How each option is shown. The option string itself stays what the dialog resolves with. */
  rows?: ReadonlyMap<string, SacredMenuRow>;
  /** Option the list opens on. */
  selected?: string;
  /** Find options for what was typed, where matching the words of their rows would not do. */
  find?(query: string): readonly DialogChoice[];
  signal?: AbortSignal;
  /** Text to read before choosing; it scrolls when it is long. */
  message?: string;
  /**
   * Deal with a choice while the dialog stays up, as a panel of settings does.
   * Resolve with how the options read now, or with nothing to let the choice
   * close the dialog as usual.
   */
  keepOpen?(option: string): Promise<ReadonlyMap<string, SacredMenuRow> | undefined>;
}

export interface TextInputPresentationOptions {
  secret?: boolean;
  signal?: AbortSignal;
  /** What to keep to while writing. It stands under the question and is quieter than it. */
  message?: string;
  /** What becomes of line breaks. "keep" asks for a passage, and the keys on the frame say how to start a line. */
  breaks?: LineBreaks;
  /** The text answers the tutor: when the learner turns away from it halfway, it moves to the composer. */
  keepDraft?: boolean;
}

export interface TuiDialogDeps {
  renderer: CliRenderer;
  theme: TuiTheme;
  motion: MotionScheduler;
  /** The box dialogs lie over and dim: the whole terminal. */
  shell: Pick<BoxRenderable, "add">;
  /** The part of it they are centred in: all but the side panel, which `left` steps over. */
  desk(): OverlayDesk & { readonly left: number };
  /** Composer input; receives a preserved draft when a text dialog is cancelled. */
  input: Pick<HostComposer, "value">;
  status: HostStatusLine;
  getFocusArea(): TuiFocusArea;
  setFocusArea(area: TuiFocusArea): void;
  /** Called when a dialog takes the keys; `scrollable` means it has a PgUp/PgDn body. */
  onOpen(scrollable: boolean): void;
  /** Called once no dialog is left on screen, whatever the cause. */
  onClose(): void;
}

export interface TuiDialogs {
  presentSelect(title: string, options: string[], presentation?: SelectPresentationOptions): Promise<string | undefined>;
  presentTextInput(title: string, prefill?: string, placeholder?: string, presentation?: TextInputPresentationOptions): Promise<string | undefined>;
  /** True while a dialog is on screen. */
  isOpen(): boolean;
  /** Close the open dialog as if Escape were pressed. */
  cancel(): void;
  /** Page the dialog body. Returns false when the open dialog has no scrollable body. */
  scroll(direction: -1 | 1): boolean;
  /** Move the selection of the open list without taking the keyboard from its filter. */
  move(direction: -1 | 1): void;
  focusNext(): void;
  focusPrevious(): void;
  /** True when the filter field of a select dialog holds focus. */
  searchFocused(): boolean;
}

/** One dialog on screen, as the keyboard sees it. */
interface LiveDialog {
  /** What Tab moves between; the first takes the keyboard when the dialog opens. */
  readonly stops: readonly [Renderable, ...Renderable[]];
  readonly filter?: InputRenderable;
  /** Fit the dialog to the desk; called again when the terminal changes size. */
  place(): void;
  cancel(): void;
  scroll?(direction: -1 | 1): void;
  move?(direction: -1 | 1): void;
}

/** Something to write on in a dialog. */
interface TextField {
  readonly row: BoxRenderable;
  readonly line: InputRenderable;
  /** Rows it would like in a frame `inside` cells wide. */
  rows(inside: number): number;
  /** Give it the rows it gets. */
  fit(rows: number): void;
}

/** Up to this many options are read at a glance and need no filter. */
const SHORT_LIST = 7;
/** Rows kept under a list for the words that did not fit in the selected row. */
const MAX_REST = 3;
/** With fewer rows than this, they are worth one at most to a list that has to scroll. */
const SHORT_TERMINAL = 30;
/** Cells in front of the text of a field: its glyph and a blank. */
const FIELD_MARK = 2;
/** Rows a passage has from the start, which says better than words that there is room for more than one line. */
const PASSAGE_ROWS = 3;

export function createTuiDialogs(deps: TuiDialogDeps): TuiDialogs {
  const { renderer, theme, motion, shell, desk, input, status, getFocusArea, setFocusArea, onOpen, onClose } = deps;
  const { ascii } = theme;
  const plain = (text: string) => (ascii ? asciiText(text) : text);
  const stack: LiveDialog[] = [];
  let returnFocus: TuiFocusArea = "composer";
  let sequence = 0;

  const boxFor = (natural: number, needs: (inside: number) => OverlayNeeds): OverlayBox => {
    const room = desk();
    const box = overlayBox(room, natural, needs);
    return { ...box, left: room.left + box.left };
  };
  const takeKeys = (dialog: LiveDialog) => {
    onOpen(dialog.scroll !== undefined);
    dialog.stops[0].focus();
  };
  const placeAll = () => { for (const dialog of stack) dialog.place(); };

  /**
   * Build a dialog in a frame, run it until something finishes it, and put
   * everything back. `closing` runs just before the dialog is taken down, and
   * may return what is left to do once the keyboard is back where it was.
   */
  const present = (
    { heading, signal, closing }: { heading: string; signal?: AbortSignal; closing?(cancelled: boolean): (() => void) | undefined },
    build: (frame: DialogFrame, id: string, finish: (value?: string) => void, fail: (error: unknown) => void) => Omit<LiveDialog, "cancel">,
  ): Promise<string | undefined> => new Promise((resolve, reject) => {
    if (signal?.aborted) return resolve(undefined);
    const id = `keating-dialog-${sequence += 1}`;
    const finish = (value?: string, cancelled = false) => {
      const at = stack.indexOf(dialog);
      if (at < 0) return;
      signal?.removeEventListener("abort", onAbort);
      const afterwards = closing?.(cancelled);
      const hadKeys = at === stack.length - 1;
      stack.splice(at, 1);
      frame.destroy();
      const beneath = stack.at(-1);
      if (!beneath) {
        renderer.off(CliRenderEvents.RESIZE, placeAll);
        onClose();
        setFocusArea(returnFocus === "sidebar" && desk().left === 0 ? "composer" : returnFocus);
      } else if (hadKeys) takeKeys(beneath);
      afterwards?.();
      resolve(value);
    };
    const onAbort = () => finish(undefined);
    const frame = new DialogFrame(renderer, { id, theme, motion, heading, onOutside: () => { if (stack.at(-1) === dialog) finish(undefined, true); } });
    const fail = (error: unknown) => {
      reject(error instanceof Error ? error : new Error(String(error)));
      finish();
    };
    const dialog: LiveDialog = { ...build(frame, id, finish, fail), cancel: () => finish(undefined, true) };
    if (stack.length === 0) {
      returnFocus = getFocusArea();
      renderer.on(CliRenderEvents.RESIZE, placeAll);
    }
    stack.push(dialog);
    signal?.addEventListener("abort", onAbort, { once: true });
    dialog.place();
    shell.add(frame.root);
    takeKeys(dialog);
    frame.unfold();
  });

  /** Words above what there is to do, wrapped here so that their rows can be counted. */
  const leadText = (id: string, { lead, question }: Pick<OverlayTitle, "lead" | "question">) => {
    const text = new TextRenderable(renderer, {
      id: `${id}-lead`, content: "", ...theme.type(question ? "text" : "muted", question), width: "100%",
      marginLeft: PAGE_WORDS - PAGE_GLYPH, marginBottom: 1, flexShrink: 0, visible: lead !== "",
    });
    const lines = (inside: number) => sacredWrapText(plain(lead), Math.max(8, inside - (PAGE_WORDS - PAGE_GLYPH) - 1));
    return {
      text,
      /** Rows it takes in a frame `inside` cells wide, with the blank one under it. */
      rows: (inside: number) => (lead ? lines(inside).length + 1 : 0),
      fit(inside: number) {
        const wrapped = lines(inside);
        text.content = wrapped.join("\n");
        text.height = wrapped.length;
      },
    };
  };

  /** The row a field stands in, begun with the glyph that says it can be written on. */
  const fieldRow = (id: string) => {
    const row = new BoxRenderable(renderer, { id: `${id}-field`, width: "100%", flexDirection: "row", gap: FIELD_MARK - 1, flexShrink: 0 });
    row.add(new TextRenderable(renderer, { id: `${id}-prompt`, content: ascii ? ">" : "›", ...theme.type("accent"), width: 1, height: 1, flexShrink: 0 }));
    return row;
  };
  const filterField = (id: string) => {
    const row = fieldRow(id);
    const line = new InputRenderable(renderer, { ...writingStyle(theme), id: `${id}-input`, placeholder: "Type to filter" });
    row.add(line);
    return { row, line };
  };
  /** Something to write that grows with its text. */
  const textField = (id: string, placeholder: string, breaks: LineBreaks, value?: string): TextField => {
    const row = fieldRow(id);
    const line = new GrowingInput(renderer, { id: `${id}-input`, theme, breaks, value, placeholder: plain(placeholder) });
    const least = breaks === "keep" ? PASSAGE_ROWS : 1;
    row.add(line);
    return {
      row, line,
      rows: (inside) => Math.max(least, line.rowsAt(inside - FIELD_MARK)),
      fit(rows) { row.height = line.rows = rows; },
    };
  };
  /** A secret is typed off screen; what shows in its place is only how long it is. */
  const secretField = (id: string, placeholder: string): TextField => {
    const row = fieldRow(id);
    const line = new InputRenderable(renderer, { ...writingStyle(theme), id: `${id}-input`, position: "absolute", left: -1_000, width: 40, showCursor: false });
    const shown = new TextRenderable(renderer, { id: `${id}-hidden`, content: "", flexGrow: 1, height: 1, wrapMode: "none" });
    const paint = () => {
      const length = [...line.value].length;
      shown.content = chromeText(theme, length === 0
        ? [{ text: plain(placeholder), ink: "muted" }]
        : [{ text: (ascii ? "*" : "•").repeat(Math.min(length, 24)), ink: "text" }, { text: `  ${length} character${length === 1 ? "" : "s"}`, ink: "muted" }]);
    };
    line.on(InputRenderableEvents.INPUT, paint);
    paint();
    row.add(line);
    row.add(shown);
    return { row, line, rows: () => 1, fit() {} };
  };

  const presentSelect = (title: string, options: string[], presentation: SelectPresentationOptions = {}): Promise<string | undefined> => {
    const titled = overlayTitle(title);
    const read = (given = presentation.rows) => (
      options.map((option) => given?.get(option) ?? overlayOptionRow(option, presentation.descriptions?.get(option)))
    );
    let rows = read();
    const filtered = presentation.initialFocus === "filter" || (presentation.initialFocus !== "list" && options.length > SHORT_LIST);
    return present({ heading: titled.heading, signal: presentation.signal }, (frame, id, finish, fail) => {
      const lead = leadText(id, titled);
      frame.content.add(lead.text);

      const message = plain(presentation.message ?? "");
      const messageLines = (width: number) => (message ? sacredWrapText(message, width - 4) : []);
      const body = message ? {
        box: createScrollBox(renderer, theme, {
          id: `${id}-message`, width: "100%", flexShrink: 0, marginBottom: 1, paddingLeft: PAGE_WORDS - PAGE_GLYPH,
        }),
        text: new TextRenderable(renderer, { id: `${id}-message-text`, content: "", wrapMode: "none", ...theme.type("text") }),
      } : undefined;
      if (body) {
        // A click in the text must not take the keyboard from the choices.
        body.box.focusable = false;
        body.box.add(body.text);
        frame.content.add(body.box);
      }

      const search = filtered ? filterField(id) : undefined;
      const count = new TextRenderable(renderer, { id: `${id}-count`, content: "", ...theme.type("muted"), height: 1, flexShrink: 0 });
      if (search) {
        search.row.marginBottom = 1;
        search.row.paddingRight = 1;
        search.row.add(count);
        frame.content.add(search.row);
      }

      const list = new SacredMenuRenderable(renderer, {
        id: `${id}-list`, theme, width: "100%", flexShrink: 0,
        // The filter hands Enter and the arrows to the list, so the bar is filled whichever of the two is focused.
        emphasis: "always",
        options: rows.map((row, index) => menuOption(row, options[index])),
      });
      frame.content.add(list);
      /** What was cut from the selected row, in full. */
      const rest = new TextRenderable(renderer, {
        id: `${id}-rest`, content: "", ...theme.type("muted"), width: "100%", marginTop: 1, marginLeft: PAGE_WORDS - PAGE_GLYPH, flexShrink: 0, visible: false,
      });
      frame.content.add(rest);

      // A renderable's own size is only known once it has been laid out, so what was given out is kept here.
      let inside = 0;
      let listRows = 0;
      let mostRest = MAX_REST;
      /** The rows on screen, which are fewer than `rows` while something is typed in the filter. */
      let shown: readonly SacredMenuRow[] = rows;
      /** Something is typed in the filter. */
      let searching = false;
      /** What is cut, by row, from a list of this size. */
      const cutFrom = (of: readonly SacredMenuRow[], width: number, height: number) => (
        menuLines(of, { width, height, dense: searching, glyphMode: theme.profile.design.glyphMode }).cut
      );
      const wrapRest = (words: string, width = inside) => {
        const room = width - (PAGE_WORDS - PAGE_GLYPH) - 1;
        const lines = sacredWrapText(words.replace(/\s+/g, " "), room);
        return lines.length <= mostRest ? lines
          : [...lines.slice(0, mostRest - 1), sacredTruncateText(lines.slice(mostRest - 1).join(" "), room, theme.profile.design.glyphMode)];
      };
      let cut: ReadonlyMap<number, string> = new Map();
      const paintSelection = () => {
        const at = list.getSelectedIndex();
        const ink = shown[at]?.ink;
        list.fill = ink && ink !== "muted" ? ink : "fill";
        rest.content = wrapRest(cut.get(at) ?? "").join("\n");
      };
      const place = () => {
        const longest = Math.max(0, ...message.split("\n").map(sacredTextWidth));
        const restRows = (width: number) => (
          Math.max(0, ...[...cutFrom(rows, width, desk().height - OVERLAY_FRAME.rows).values()].map((words) => wrapRest(words, width).length))
        );
        const fitted = (most: number) => {
          mostRest = most;
          return boxFor(Math.max(menuWidth(rows), sacredTextWidth(titled.lead) + 3, longest + 4), (width) => {
            const below = restRows(width);
            return {
              fixed: lead.rows(width) + (search ? 2 : 0) + (body ? 1 : 0) + (below > 0 ? below + 1 : 0),
              body: messageLines(width).length,
              list: menuHeight(rows),
            };
          });
        };
        let box = fitted(MAX_REST);
        if (desk().height < SHORT_TERMINAL && box.list < menuHeight(rows)) box = fitted(1);
        inside = box.width - OVERLAY_FRAME.columns;
        lead.fit(inside);
        const below = restRows(inside);
        if (below > 0) rest.height = below;
        rest.visible = below > 0;
        const said = messageLines(inside);
        const reading = box.body < said.length;
        if (body) {
          body.text.content = said.join("\n");
          body.box.height = box.body;
          body.box.verticalScrollBar.visible = reading && !ascii;
        }
        listRows = box.list;
        list.height = listRows;
        frame.place(box, [...(reading ? ["PgUp/PgDn read"] : search ? ["↑/↓ move"] : []), "↵ choose", "esc close"].join(" · "));
        cut = cutFrom(shown, inside, listRows);
        paintSelection();
      };
      const everything = () => rows.map((row, index): DialogChoice => ({ option: options[index]!, row }));
      const matching = (query: string) => filterSearchOptions(
        rows.map((row, index) => ({ label: row.label, description: `${row.detail ?? ""} ${options[index]}`, value: String(index) })),
        query,
      ).map(({ value }): DialogChoice => ({ option: options[Number(value)]!, row: rows[Number(value)]! }));
      const narrow = (query: string) => {
        searching = query.trim() !== "";
        const found = !searching ? everything() : presentation.find?.(query) ?? matching(query);
        shown = found.length > 0 ? found.map(({ row }) => row) : [{ label: `Nothing matches "${query.trim()}"`, ink: "muted" }];
        cut = cutFrom(shown, inside, listRows);
        list.query = found.length > 0 ? query : "";
        // There is nothing to choose in saying that nothing was found.
        list.emphasis = found.length > 0 ? "always" : "none";
        // Ranked by how well they match, the rows leave their groups, but still say which they came from.
        list.dense = searching;
        list.options = shown.map((row, index) => menuOption(row, found[index]?.option));
        list.setSelectedIndex(0);
        count.content = searching ? `${found.length} of ${rows.length}` : "";
        paintSelection();
      };
      let working = false;
      const answer = async (option: string) => {
        if (!presentation.keepOpen) return finish(option);
        if (working) return;
        working = true;
        try {
          const next = await presentation.keepOpen(option);
          if (!next) return finish(option);
          rows = read(next);
          const at = list.getSelectedIndex();
          narrow(search?.line.value ?? "");
          list.setSelectedIndex(at);
          place();
        } catch (error) {
          // Whoever leaves in the meantime takes the dialog along.
          if (!renderer.isDestroyed) fail(error);
        } finally {
          working = false;
        }
      };
      const choose = () => {
        const value: unknown = list.getSelectedOption()?.value;
        if (typeof value === "string") void answer(value);
      };
      list.on(SelectRenderableEvents.SELECTION_CHANGED, paintSelection);
      list.on(SelectRenderableEvents.ITEM_SELECTED, choose);
      if (presentation.selected !== undefined) list.selectedIndex = Math.max(0, options.indexOf(presentation.selected));

      if (search) {
        search.line.on(InputRenderableEvents.INPUT, () => narrow(search.line.value));
        search.line.on(InputRenderableEvents.ENTER, choose);
      } else {
        const hotkeys = overlayHotkeys(rows);
        list.onKeyDown = (key) => {
          const index = key.ctrl || key.meta ? undefined : key.name === "space" ? list.getSelectedIndex() : hotkeys.get(key.name.toLowerCase());
          if (index === undefined) return;
          key.preventDefault();
          list.setSelectedIndex(index);
          choose();
        };
      }
      return {
        stops: search ? [search.line, list] : [list],
        filter: search?.line,
        place,
        ...(body ? { scroll: (direction: -1 | 1) => body.box.scrollBy(direction * Math.max(1, body.box.height - 1)) } : {}),
        move: (direction) => { if (direction < 0) list.moveUp(); else list.moveDown(); },
      };
    });
  };

  const presentTextInput = (
    title: string,
    prefill?: string,
    placeholder?: string,
    presentation: TextInputPresentationOptions = {},
  ): Promise<string | undefined> => {
    const titled = overlayTitle(title);
    const { breaks = "join", keepDraft, secret } = presentation;
    const passage = breaks === "keep";
    const words = placeholder ?? "Write here…";
    let typed = () => prefill ?? "";
    const closing = (cancelled: boolean) => {
      const draft = typed();
      if (!cancelled || !keepDraft || draft.trim() === "" || draft === prefill) return undefined;
      return () => {
        // Under a question the learner had already begun there, never in its place.
        input.value = input.value.trim() === "" ? draft : `${input.value}\n${draft}`;
        status.content = "What you wrote is in the composer";
      };
    };
    return present({ heading: titled.heading, signal: presentation.signal, closing }, (frame, id, finish) => {
      const lead = leadText(id, titled);
      const message = leadText(`${id}-message`, { lead: presentation.message ?? "", question: false });
      const { row, line, rows, fit } = secret ? secretField(id, words) : textField(id, words, breaks, prefill);
      typed = () => line.value;
      frame.content.add(lead.text);
      frame.content.add(message.text);
      frame.content.add(row);
      const place = () => {
        const box = boxFor(Math.max(passage ? 76 : 56, sacredTextWidth(titled.lead) + 3), (inside) => ({ fixed: lead.rows(inside) + message.rows(inside), body: rows(inside), list: 0 }));
        lead.fit(box.width - OVERLAY_FRAME.columns);
        message.fit(box.width - OVERLAY_FRAME.columns);
        fit(Math.max(1, box.body));
        frame.place(box, ["↵ done", ...(passage ? ["^J new line"] : []), "esc close"].join(" · "));
      };
      line.on(InputRenderableEvents.INPUT, place);
      line.on(InputRenderableEvents.ENTER, () => finish(line.value));
      return { stops: [line], place };
    });
  };

  const top = () => stack.at(-1);
  return {
    presentSelect,
    presentTextInput,
    isOpen: () => stack.length > 0,
    cancel: () => top()?.cancel(),
    scroll(direction) {
      const scroll = top()?.scroll;
      scroll?.(direction);
      return scroll !== undefined;
    },
    move: (direction) => top()?.move?.(direction),
    focusNext: () => { const stops = top()?.stops; (stops?.[1] ?? stops?.[0])?.focus(); },
    focusPrevious: () => top()?.stops[0].focus(),
    searchFocused: () => top()?.filter?.focused === true,
  };
}
