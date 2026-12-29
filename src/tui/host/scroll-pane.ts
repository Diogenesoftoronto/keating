/**
 * What scrolls on the page: the conversation, and long text in a dialog. It has
 * the thumb the lists have; OpenTUI's own bar takes a column from the text once
 * it shows, and gives its thumb one cell however much there is to scroll.
 *
 * A pane never takes a reader away from the lines they are reading. One that
 * sticks to its end goes along with what is added there only while the end is
 * in view, and lines that are set again for another width stay where they were.
 */
import {
  Renderable,
  ScrollBoxRenderable,
  type MouseEvent,
  type OptimizedBuffer,
  type RenderContext,
  type ScrollBoxOptions,
} from "@opentui/core";
import type { TuiColorRole } from "../palette.js";
import { paintThumb, scrollThumb, type ScrolledLines } from "../scroll-thumb.js";
import type { TuiTheme } from "./theme.js";

export interface ScrollPaneOptions extends ScrollBoxOptions {
  theme: TuiTheme;
  /** What a place in the pane is told by, from top to bottom; without it a place is only a row. */
  blocks?: () => Iterable<Renderable>;
}

/** A place that holds when lines are set again: a block, and how far into it. */
interface Place {
  readonly block: Renderable;
  readonly into: number;
  /** The row it was on when the pane was last drawn. */
  readonly row: number;
}

const heightOf = (block: Renderable): number => block.getLayoutNode().getComputedLayout().height;

/** Rows from the top of `whole` to the top of `part`, which is somewhere in it, by the latest layout. */
export function rowWithin(whole: Renderable, part: Renderable): number {
  let row = 0;
  for (let at: Renderable | null = part; at && at !== whole; at = at.parent) row += at.getLayoutNode().getComputedLayout().top;
  return row;
}

export class ScrollPane extends ScrollBoxRenderable {
  private readonly thumb: Thumb;
  private readonly blocks: () => Iterable<Renderable>;
  private place: Place | null = null;
  /** The first row in view when the layout under way began. */
  private found = 0;

  constructor(ctx: RenderContext, { theme, blocks = () => [], ...options }: ScrollPaneOptions) {
    super(ctx, { scrollY: true, scrollX: false, ...options });
    this.blocks = blocks;
    // Setting a bar by hand is what stops OpenTUI from showing it when the content overflows.
    this.verticalScrollBar.visible = false;
    this.horizontalScrollBar.visible = false;
    this.thumb = new Thumb(ctx, theme, this);
    this.wrapper.add(this.thumb);
    this.content.on("resize", () => this.keepPlace());
  }

  get lines(): ScrolledLines {
    return { first: this.scrollTop, visible: this.viewport.height, total: this.content.height };
  }

  /** There is nothing below what is in view. */
  get atEnd(): boolean {
    const { first, visible, total } = this.lines;
    return first + visible >= total;
  }

  set thumbInk(role: TuiColorRole) {
    this.thumb.ink = role;
  }

  /** Go to the end, and along with what is added there. */
  toEnd(): void {
    this.scrollTop = this.scrollHeight;
  }

  /** Bring `line` of a block into view: under the block's beginning where both fit, otherwise under some of what leads up to it. */
  reveal(block: Renderable, line = 0): void {
    const top = rowWithin(this.content, block);
    const { visible } = this.lines;
    this.scrollTop = line < visible - 1 ? top : top + line - Math.floor(visible / 3);
  }

  protected override onUpdate(deltaTime: number): void {
    super.onUpdate(deltaTime);
    this.found = this.scrollTop;
  }

  protected override renderSelf(buffer: OptimizedBuffer): void {
    super.renderSelf(buffer);
    if (this.atEnd) this.place = null;
    else if (this.scrollTop !== this.place?.row) this.place = this.placeAt(this.scrollTop);
  }

  private placeAt(row: number): Place | null {
    let place: Place | null = null;
    for (const block of this.blocks()) {
      const top = rowWithin(this.content, block);
      if (top > row) break;
      place = { block, into: (row - top) / Math.max(1, heightOf(block)), row };
    }
    return place;
  }

  /** The content has another height. Unless the learner has just moved on, what they had at the top stays there. */
  private keepPlace(): void {
    const { place } = this;
    if (!place || place.block.isDestroyed || this.found !== place.row) return;
    this.scrollTop = rowWithin(this.content, place.block) + Math.round(place.into * heightOf(place.block));
    this.place = { ...place, row: this.scrollTop };
  }
}

/** The thumb in a pane's last column. It can be dragged, and a press beside it brings it there. */
class Thumb extends Renderable {
  private _ink: TuiColorRole = "border";
  /** The row the pointer took hold of it on, and what was the first line in view then. */
  private held: { readonly row: number; readonly first: number } | null = null;

  constructor(ctx: RenderContext, private readonly theme: TuiTheme, private readonly pane: ScrollPane) {
    super(ctx, { position: "absolute", top: 0, right: 0, width: 1, height: "100%" });
  }

  set ink(role: TuiColorRole) {
    if (role === this._ink) return;
    this._ink = role;
    this.requestRender();
  }

  protected override renderSelf(buffer: OptimizedBuffer): void {
    paintThumb(buffer, this.theme, this.x, this.y, this.pane.lines, this._ink);
  }

  protected override onMouseEvent(event: MouseEvent): void {
    const { lines } = this.pane;
    const thumb = scrollThumb(lines);
    if (event.type === "up" || event.type === "drag-end") this.held = null;
    if (!thumb || (event.type !== "down" && event.type !== "drag")) return;
    const row = event.y - this.y;
    const linesPerRow = (lines.total - lines.visible) / Math.max(1, lines.visible - thumb.rows);
    if (event.type === "down") {
      if (event.button !== 0) return;
      if (row < thumb.top || row >= thumb.top + thumb.rows) this.pane.scrollTop = (row - (thumb.rows - 1) / 2) * linesPerRow;
      this.held = { row, first: this.pane.scrollTop };
    } else if (this.held) {
      this.pane.scrollTop = this.held.first + (row - this.held.row) * linesPerRow;
    }
    // The press is not one on the text beside it.
    event.stopPropagation();
    event.preventDefault();
  }
}

const MORE_BELOW = { unicode: "↓ more below", ascii: "v more below" } as const;
const NEW_BELOW = { unicode: "↓ new below", ascii: "v new below" } as const;

/** Under a pane: says that it goes on, and whether something has been added since its end was in view. A click goes there. */
export class BelowMark extends Renderable {
  private unseen = false;

  constructor(ctx: RenderContext, private readonly theme: TuiTheme, private readonly pane: ScrollPane, options: { id: string; right: number }) {
    super(ctx, { position: "absolute", bottom: -1, width: MORE_BELOW.unicode.length, height: 1, ...options });
  }

  /** Something has been added at the end. */
  added(): void {
    this.unseen = true;
  }

  protected override renderSelf(buffer: OptimizedBuffer): void {
    if (this.pane.atEnd) {
      this.unseen = false;
      return;
    }
    const words = (this.unseen ? NEW_BELOW : MORE_BELOW)[this.theme.profile.design.glyphMode];
    const { fg, attributes } = this.theme.type(this.unseen ? "accent" : "muted");
    buffer.drawText(words, this.x + this.width - words.length, this.y, fg, undefined, attributes);
  }

  protected override onMouseEvent(event: MouseEvent): void {
    if (event.type !== "down" || event.button !== 0 || this.pane.atEnd) return;
    event.stopPropagation();
    event.preventDefault();
    this.pane.toEnd();
  }
}
