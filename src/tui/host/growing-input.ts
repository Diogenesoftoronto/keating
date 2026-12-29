/**
 * A line to write on that becomes several. OpenTUI's own input holds one: it
 * drops the line breaks out of what is pasted and scrolls sideways once it is
 * full. This one wraps at words and grows with the text; when it has as many
 * rows as it may take it follows the cursor, with a thumb in the cell to its
 * right, which whoever lays it out keeps clear.
 */
import {
  InputRenderable,
  InputRenderableEvents,
  TextareaRenderable,
  decodePasteBytes,
  stripAnsiSequences,
  type InputKeyBinding,
  type InputRenderableOptions,
  type OptimizedBuffer,
  type PasteEvent,
  type RenderContext,
} from "@opentui/core";
import { paintThumb } from "../scroll-thumb.js";
import type { TuiTheme } from "./theme.js";

/** What becomes of a line break: a passage keeps it, a sentence has a space there, a code or an address closes up. */
export type LineBreaks = "keep" | "join" | "drop";

export interface GrowingInputOptions extends InputRenderableOptions {
  theme: TuiTheme;
  breaks: LineBreaks;
}

/**
 * Enter finishes, as it does in every field. Ctrl+J starts a new line in any
 * terminal; Shift+Enter and Alt+Enter do in those that tell them from Enter.
 */
const KEYS: InputKeyBinding[] = [
  { name: "j", ctrl: true, action: "newline" },
  { name: "linefeed", action: "newline" },
  ...["return", "kpenter"].flatMap((name): InputKeyBinding[] => [
    { name, shift: true, action: "newline" },
    { name, meta: true, action: "newline" },
  ]),
  // OpenTUI takes these to the ends of the whole text.
  { name: "home", action: "visual-line-home" },
  { name: "end", action: "visual-line-end" },
  { name: "home", ctrl: true, action: "buffer-home" },
  { name: "end", ctrl: true, action: "buffer-end" },
];

/** How text looks while it is written, in the composer and in the dialogs' fields. */
export function writingStyle(theme: TuiTheme) {
  const text = theme.ink("text");
  const surface = theme.ground("surface");
  return {
    // OpenTUI stops at a thousand characters, which a pasted passage easily exceeds.
    maxLength: 100_000,
    textColor: text,
    focusedTextColor: text,
    placeholderColor: theme.ink("muted"),
    backgroundColor: surface,
    focusedBackgroundColor: surface,
    cursorColor: theme.ink("accent"),
    // As wide as the row it stands in allows. By the width of its text it would push the frame's edge out of sight.
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 0,
  };
}

export class GrowingInput extends InputRenderable {
  private readonly theme: TuiTheme;
  private readonly breaks: LineBreaks;

  constructor(ctx: RenderContext, { theme, breaks, value = "", ...options }: GrowingInputOptions) {
    super(ctx, { ...writingStyle(theme), ...options, keyBindings: KEYS });
    this.theme = theme;
    this.breaks = breaks;
    this.wrapMode = "word";
    this.height = "auto";
    this.value = value;
  }

  /** Most rows it may take; longer text scrolls. */
  set rows(most: number) {
    this.maxHeight = most;
  }

  /** Rows its text fills at a width of `columns`, known before anything has been laid out. */
  rowsAt(columns: number): number {
    return Math.max(1, this.editorView.measureForDimensions(Math.max(1, columns), 1)?.lineCount ?? 1);
  }

  override get value(): string {
    return this.plainText;
  }

  override set value(value: string) {
    const text = this.taken(value).slice(0, this.maxLength);
    if (text === this.plainText) return;
    this.setText(text);
    this.gotoBufferEnd();
    this.emit(InputRenderableEvents.INPUT, text);
  }

  override insertText(text: string): void {
    const added = this.taken(text).slice(0, Math.max(0, this.maxLength - this.plainText.length));
    if (!added) return;
    // Past the single-line input, which would take the line breaks out again.
    TextareaRenderable.prototype.insertText.call(this, added);
    this.emit(InputRenderableEvents.INPUT, this.plainText);
  }

  override handlePaste(event: PasteEvent): void {
    // A line copied together with its end does not ask for an empty one after it.
    this.insertText(stripAnsiSequences(decodePasteBytes(event.bytes)).replace(/[\r\n]+$/, ""));
  }

  override newLine(): boolean {
    if (this.breaks === "keep") this.insertText("\n");
    return true;
  }

  /** Start a line under the one the cursor is in. */
  openLine(): void {
    this.gotoLineTextEnd();
    this.newLine();
  }

  /** `text` with its line breaks as this field has them. */
  private taken(text: string): string {
    if (this.breaks === "keep") return text.replace(/\r\n?/g, "\n");
    return this.breaks === "join" ? text.replace(/[ \t]*[\r\n]\s*/g, " ") : text.replace(/[\r\n]+/g, "");
  }

  protected override renderSelf(buffer: OptimizedBuffer): void {
    super.renderSelf(buffer);
    const lines = { first: this.scrollY, visible: this.height, total: this.editorView.getTotalVirtualLineCount() };
    paintThumb(buffer, this.theme, this.x + this.width, this.y, lines, this.theme.ground("surface"));
  }
}
