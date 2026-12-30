/**
 * The page about a codebase: something to read above what can be done with it.
 * What stands on it is decided in `../codebase/pages.ts` and what comes next in
 * `flows/codebase.ts`; this sets both for the room there is and reports what
 * was chosen. As on the home screen the composer keeps the keyboard, so a
 * question about what is on the page can be typed at any moment, and the keys
 * an empty composer has no use for work the page.
 */
import { BoxRenderable, SelectRenderableEvents, StyledText, TextRenderable, type CliRenderer, type TextChunk } from "@opentui/core";
import { setBlocks } from "../codebase/blocks.js";
import type { StudyPage, StudyRow } from "../codebase/pages.js";
import type { ChromeSpan } from "../chrome.js";
import { PAGE_GLYPH, PAGE_MARGIN, PAGE_WORDS, type TuiPage } from "../page.js";
import { SacredMenuRenderable, menuHeight, menuLines, menuOption } from "../sacred-menu.js";
import { sacredTruncateText, sacredWrapText } from "../sacred.js";
import { BelowMark, ScrollPane } from "./scroll-pane.js";
import type { TuiTheme } from "./theme.js";

/** What the learner did with a page. */
export type StudyAnswer =
  | { readonly kind: "row"; readonly id: string }
  /** Left or right. */
  | { readonly kind: "side"; readonly by: -1 | 1 }
  | { readonly kind: "back" };

/** Makes the page again whenever something it says has changed: the size, the facts, or the row that is marked. */
export type StudyPageMaker = (marked: string | null) => StudyPage;

/** Rows kept under the list for the words that did not fit in the marked row. */
const MOST_REST = 2;
/** With fewer rows than this, groups run together. */
const AIRY = 26;

export class CodebaseScreen {
  readonly root: BoxRenderable;
  /** The title, the keys or what stands on the page is another. */
  onChange: (() => void) | null = null;
  private readonly theme: TuiTheme;
  private readonly reading: BoxRenderable;
  private readonly pane: ScrollPane;
  private readonly below: BelowMark;
  private readonly text: TextRenderable;
  private readonly menu: SacredMenuRenderable;
  private readonly rest: TextRenderable;
  private page: Pick<TuiPage, "columns" | "rows"> = { columns: 0, rows: 0 };
  private maker: StudyPageMaker | null = null;
  private shown: StudyPage | null = null;
  private answer: ((answer: StudyAnswer) => void) | null = null;
  private cut: ReadonlyMap<number, string> = new Map();
  private restRows = 0;
  private laying = false;

  constructor(renderer: CliRenderer, theme: TuiTheme) {
    this.theme = theme;
    const id = "keating-open-tui-codebase";
    this.root = new BoxRenderable(renderer, { id, width: "100%", flexGrow: 1, flexShrink: 1, flexBasis: 0, flexDirection: "column", overflow: "hidden", visible: false });
    this.reading = new BoxRenderable(renderer, { id: `${id}-reading`, width: "100%", flexShrink: 0, marginBottom: 1 });
    this.pane = new ScrollPane(renderer, { id: `${id}-pane`, theme, width: "100%", height: "100%", paddingLeft: PAGE_WORDS });
    this.pane.focusable = false;
    this.text = new TextRenderable(renderer, { id: `${id}-text`, content: "", wrapMode: "none" });
    this.below = new BelowMark(renderer, theme, this.pane, { id: `${id}-below`, right: PAGE_MARGIN });
    this.menu = new SacredMenuRenderable(renderer, { id: `${id}-menu`, theme, emphasis: "always", height: 1, flexShrink: 0, marginLeft: PAGE_GLYPH });
    // The learner may start typing at any moment, so a click must not take the composer's focus.
    this.menu.focusable = false;
    this.menu.on(SelectRenderableEvents.ITEM_SELECTED, () => this.choose());
    this.menu.on(SelectRenderableEvents.SELECTION_CHANGED, () => { if (!this.laying) this.marked(); });
    this.rest = new TextRenderable(renderer, { id: `${id}-rest`, content: "", ...theme.type("muted"), marginTop: 1, marginLeft: PAGE_WORDS, flexShrink: 0, visible: false });
    this.pane.add(this.text);
    this.reading.add(this.pane);
    this.reading.add(this.below);
    for (const part of [this.reading, this.menu, this.rest]) this.root.add(part);
  }

  /** The page on it now. */
  get current(): StudyPage | null {
    return this.shown;
  }

  get visible(): boolean {
    return this.root.visible;
  }

  set visible(value: boolean) {
    if (value === this.root.visible) return;
    this.root.visible = value;
    if (value) this.refresh();
  }

  /** Rows a page can use. */
  get height(): number {
    return this.page.rows;
  }

  /** Whether Enter would act on the marked row. */
  set armed(value: boolean) {
    this.menu.emphasis = value ? "always" : "none";
  }

  setPage(page: Pick<TuiPage, "columns" | "rows">): void {
    this.page = page;
    this.refresh();
  }

  /**
   * Puts a page up and resolves with what is done with it. One that comes after
   * another under the same name keeps the place in the text and in the list.
   */
  show(maker: StudyPageMaker): Promise<StudyAnswer> {
    this.maker = maker;
    this.shown = this.lay(maker(this.markedId()), this.shown);
    this.onChange?.();
    return new Promise((resolve) => { this.answer = resolve; });
  }

  /** The facts behind the page have changed. */
  refresh(): void {
    if (!this.maker || !this.shown || this.text.isDestroyed) return;
    this.shown = this.lay(this.maker(this.markedId()), this.shown);
    this.onChange?.();
  }

  /** Takes everything down; what was being waited for never comes. */
  clear(): void {
    this.maker = this.shown = this.answer = null;
    this.places.clear();
    // The learner may have left Keating altogether.
    if (this.text.isDestroyed) return;
    this.text.content = "";
    this.menu.options = [];
  }

  move(step: -1 | 1): void {
    if (!this.shown?.rows.length) return this.scroll(step, 1);
    if (step < 0) this.menu.moveUp();
    else this.menu.moveDown();
  }

  /** Page through the text, or go by `lines`. */
  scroll(direction: -1 | 1, lines = Math.max(1, this.pane.height - 2)): void {
    this.pane.scrollBy(direction * lines);
  }

  choose(): void {
    const id = this.markedId();
    if (id !== null) this.give({ kind: "row", id });
  }

  /** Chooses a row by its place, where the rows are numbered. */
  pick(place: number): boolean {
    const row = this.shown?.rows[place - 1];
    if (!row?.lead || row.lead.trim() !== String(place)) return false;
    this.menu.setSelectedIndex(place - 1);
    this.give({ kind: "row", id: row.id });
    return true;
  }

  side(by: -1 | 1): boolean {
    const sides = this.shown?.sides;
    if (!sides || !(by < 0 ? sides.back : sides.ahead)) return false;
    this.give({ kind: "side", by });
    return true;
  }

  back(): void {
    this.give({ kind: "back" });
  }

  /** What the keys do here, in the notation of the status line. */
  hints(): string[] {
    const page = this.shown;
    if (!page) return [];
    const numbered = page.rows[0]?.lead?.trim() === "1";
    return [
      ...(page.rows.length ? ["↵ choose", ...(page.rows.length > 1 ? [numbered ? "↑/↓ or its number" : "↑/↓ move"] : [])] : []),
      ...(this.pane.lines.total > this.pane.lines.visible || this.overflows ? ["PgUp/PgDn read"] : []),
      ...(page.sides ? [page.sides.back && page.sides.ahead ? "←/→ step" : page.sides.ahead ? "→ next" : `← ${page.sides.undoes ?? "step back"}`] : []),
      `esc ${page.leave ?? "back"}`,
    ];
  }

  private overflows = false;
  /** Where the learner was on pages they have left, for when they come back. */
  private readonly places = new Map<string, { readonly marked: string | null; readonly top: number }>();

  /** Notes the place on a page that is about to go. A question that is put again begins at its first answer. */
  private keepPlace(): void {
    const { shown } = this;
    if (shown && shown.question === undefined) this.places.set(shown.id, { marked: this.menu.getSelectedIndex() > 0 ? this.markedId() : null, top: this.pane.scrollTop });
  }

  private give(answer: StudyAnswer): void {
    const { answer: resolve } = this;
    this.answer = null;
    resolve?.(answer);
  }

  private markedId(): string | null {
    const option = this.menu.getSelectedOption();
    return (option?.value as StudyRow | undefined)?.id ?? null;
  }

  private marked(): void {
    if (this.shown?.follows) this.refresh();
    else this.printRest();
  }

  private lay(page: StudyPage, before: StudyPage | null): StudyPage {
    const { columns, rows: room } = this.page;
    if (columns <= 0) return page;
    const { glyphMode } = this.theme.profile.design;
    const same = before?.id === page.id;
    if (!same) this.keepPlace();
    const left = same ? undefined : this.places.get(page.id);
    const top = same ? this.pane.scrollTop : left?.top ?? 0;
    // Rows can come in above the first one, and whoever has not moved stands on the first.
    const marked = same && this.menu.getSelectedIndex() > 0 ? this.markedId() : left?.marked ?? null;
    const isDense = room < AIRY;
    const { lines } = setBlocks(page.blocks, columns - PAGE_WORDS - PAGE_MARGIN, glyphMode);

    const width = columns - PAGE_GLYPH - 1;
    const wanted = menuHeight(page.rows, isDense);
    const restIn = (height: number) => {
      const { cut } = menuLines(page.rows, { width, height, dense: isDense, glyphMode });
      return { cut, rows: Math.min(MOST_REST, Math.max(0, ...[...cut.values()].map((words) => sacredWrapText(words.replace(/\s+/g, " "), columns - PAGE_WORDS - PAGE_MARGIN).length))) };
    };
    let height = wanted;
    let rest = restIn(height);
    const restSpace = () => (rest.rows ? rest.rows + 1 : 0);
    const between = page.rows.length ? 1 : 0;
    if (lines.length + between + wanted + restSpace() > room) {
      // The choices get up to half of the page, and whatever the text leaves over.
      height = Math.min(wanted, Math.max(Math.ceil(room * 0.45) - restSpace(), room - between - lines.length - restSpace(), Math.min(3, wanted)));
      rest = restIn(height);
    }
    const read = Math.max(1, Math.min(lines.length, room - between - height - restSpace()));
    this.overflows = lines.length > read;

    this.laying = true;
    this.text.content = this.print(lines);
    this.text.height = lines.length;
    this.reading.height = read;
    this.reading.marginBottom = between;
    this.menu.visible = page.rows.length > 0;
    this.menu.width = width;
    this.menu.height = Math.max(1, height);
    this.menu.dense = isDense;
    this.menu.options = page.rows.map((row) => menuOption(row, row));
    const place = (same ? [marked] : [page.selected, marked]).map((id) => page.rows.findIndex((row) => row.id === id)).find((at) => at >= 0) ?? 0;
    if (page.rows.length) this.menu.selectedIndex = place;
    this.laying = false;
    this.cut = rest.cut;
    this.restRows = rest.rows;
    this.rest.visible = rest.rows > 0;
    this.rest.height = Math.max(1, rest.rows);
    this.printRest();
    this.pane.scrollTop = top;
    return page;
  }

  private printRest(): void {
    if (!this.restRows) return;
    const room = this.page.columns - PAGE_WORDS - PAGE_MARGIN;
    const { glyphMode } = this.theme.profile.design;
    const lines = sacredWrapText((this.cut.get(this.menu.getSelectedIndex()) ?? "").replace(/\s+/g, " "), room);
    const fitted = lines.length <= this.restRows ? lines : [...lines.slice(0, this.restRows - 1), sacredTruncateText(lines.slice(this.restRows - 1).join(" "), room, glyphMode)];
    this.rest.content = fitted.join("\n");
  }

  private print(lines: readonly (readonly ChromeSpan[])[]): StyledText {
    const chunks = lines.flatMap((line, at): TextChunk[] => [
      ...(at ? [{ __isChunk: true, text: "\n" } as TextChunk] : []),
      ...line.map((span): TextChunk => ({ __isChunk: true, text: span.text, ...this.theme.type(span.ink, span.bold) })),
    ]);
    return new StyledText(chunks.length ? chunks : [{ __isChunk: true, text: "" }]);
  }
}
