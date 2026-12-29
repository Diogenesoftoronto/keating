import {
  BoxRenderable,
  CodeRenderable,
  MarkdownRenderable,
  Renderable,
  TextAttributes,
  TextBufferRenderable,
  TextRenderable,
  type MarkdownOptions,
  type MarkdownTableOptions,
  type OptimizedBuffer,
  type RenderContext,
  type StyledText,
  type SyntaxStyle,
} from "@opentui/core";

import { studyHighlighter } from "./highlighter.js";
import { rowWithin } from "./host/scroll-pane.js";
import { ASCII_BORDER_CHARS, chromeText, type TuiTheme } from "./host/theme.js";
import { PAGE_GLYPH, PAGE_MARGIN, PAGE_WORDS } from "./page.js";
import type { TuiColorRole } from "./palette.js";
import { sacredTextWidth } from "./sacred.js";
import { prepareTerminalMarkdown } from "./terminal-markdown.js";
import {
  TRANSCRIPT_EMPTY_TEXT,
  streamCaret,
  type TranscriptEntry,
  type TranscriptEntryKind,
} from "./view-model.js";

/** Notices up to this length sit on their title's line instead of below it. */
const INLINE_NOTICE_LIMIT = 96;

/** Cells a code block stands in from the prose around it; its rule runs in them. */
const CODE_INDENT = 2;

export interface SacredTranscriptOptions {
  id?: string;
  entries?: readonly TranscriptEntry[];
  streaming?: TranscriptEntry | null;
  theme: TuiTheme;
  /** Columns of the page the transcript spans; see `page.ts` for the edges inside it. */
  width: number;
  syntaxStyle: SyntaxStyle;
  tableOptions?: MarkdownTableOptions;
  emptyText?: string;
}

interface ReconciledEntry {
  entry: TranscriptEntry;
  streaming: boolean;
}

/**
 * "line": a single dim row (tool calls, short notices).
 * "prose": glyph + Markdown body (learner and tutor turns).
 * "section": glyph + bold title + Markdown body (artifacts, errors, long notices).
 */
type EntryShape = "line" | "prose" | "section";

interface EntryLayer {
  kind: TranscriptEntryKind;
  shape: EntryShape;
  root: BoxRenderable;
  body: BoxRenderable;
  title?: TextRenderable;
  line?: TextRenderable;
  /** Dim diagnostic under a one-line entry, e.g. why a tool call failed. */
  detail?: TextRenderable;
  markdown?: MarkdownRenderable;
  /** What the Markdown was set from; an entry is set again only when one of these changes. */
  set: BodySource;
  streaming: boolean;
}

interface BodySource {
  body: string;
  detail: string | undefined;
  streaming: boolean;
  columns: number;
  links: boolean;
}

/** Tool calls and notices are routine; they recede instead of competing with the lesson. */
const ENTRY_INK: Readonly<Record<TranscriptEntryKind, TuiColorRole>> = {
  user: "info",
  assistant: "accent",
  tool: "muted",
  artifact: "success",
  notice: "muted",
  error: "danger",
};

function cleanTitle(title: string): string {
  return title.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
}

function cleanDetail(detail: string | undefined): string {
  return (detail ?? "").replace(/[\u0000-\u0008\u000b-\u001f\u007f]+/g, " ").trim();
}

function quotedDetail(detail: string): string {
  return detail
    .split("\n")
    .map((line) => (line ? `> ${line}` : ">"))
    .join("\n");
}

function nonEmptyLines(text: string): string[] {
  return text.split("\n").map((line) => line.trim()).filter(Boolean);
}

function isInlineNotice(entry: TranscriptEntry): boolean {
  const lines = nonEmptyLines(entry.body);
  return !entry.detail && lines.length <= 1 && (lines[0]?.length ?? 0) <= INLINE_NOTICE_LIMIT;
}

function entryShape(entry: TranscriptEntry): EntryShape {
  if (entry.kind === "user" || entry.kind === "assistant") return "prose";
  if (entry.kind === "tool") return "line";
  if (entry.kind === "notice" && isInlineNotice(entry)) return "line";
  return "section";
}

function reconciledEntries(
  entries: readonly TranscriptEntry[],
  streaming: TranscriptEntry | null,
): ReconciledEntry[] {
  const combined: ReconciledEntry[] = entries.map((entry) => ({ entry, streaming: false }));
  if (!streaming) return combined;

  const completedIndex = combined.findIndex(({ entry }) => entry.id === streaming.id);
  if (completedIndex >= 0) combined[completedIndex] = { entry: streaming, streaming: true };
  else combined.push({ entry: streaming, streaming: true });
  return combined;
}

/**
 * The learner's turn lies on a band. Its first and last rows are half as deep
 * as the others, so the band has air around its words without two empty rows,
 * and stands in for the blank lines that part other turns.
 */
class BandRenderable extends BoxRenderable {
  constructor(ctx: RenderContext, id: string, private readonly theme: TuiTheme) {
    super(ctx, { id, width: "100%", flexDirection: "row", paddingTop: 1, paddingBottom: 1 });
  }

  protected override renderSelf(buffer: OptimizedBuffer): void {
    const { screenX: x, screenY: y, width, height } = this;
    const [raised, surface] = [this.theme.ground("raised"), this.theme.ground("surface")];
    buffer.fillRect(x, y + 1, width, Math.max(0, height - 2), raised);
    buffer.drawText("▄".repeat(width), x, y, raised, surface);
    buffer.drawText("▀".repeat(width), x, y + height - 1, raised, surface);
  }
}

/** The texts printed in `whole`, from top to bottom. */
function* textsIn(whole: Renderable): Generator<TextBufferRenderable> {
  if (whole instanceof TextBufferRenderable) yield whole;
  for (const part of whole.getChildren()) yield* textsIn(part);
}

/** Blocks of code that have been drawn, and so have a rule to run beside them. */
const ruled = new WeakSet<Renderable>();

/**
 * How code, quotations, tables and rules differ from OpenTUI's own rendering:
 * they keep the indent they were given, code stands in behind a thin rule, and
 * every line is drawn in the terminal's glyphs. Each block is adjusted where
 * OpenTUI made it, so streaming still updates it in place.
 */
function markdownBlocks({ ascii }: TuiTheme): MarkdownOptions["renderNode"] {
  const renderNode: NonNullable<MarkdownOptions["renderNode"]> = (token, { defaultRender }) => {
    if (!["code", "blockquote", "table", "hr"].includes(token.type)) return null;
    const block = defaultRender();
    if (!block) return null;
    // Markdown keeps no indent for these; the blanks before their first line are all there is of it.
    block.marginLeft = /^ */.exec(token.raw)![0].length + (token.type === "code" ? CODE_INDENT : 0);
    block.width = "auto";
    if (token.type === "code") ruled.add(block);
    if (ascii && block instanceof BoxRenderable) block.customBorderChars = ASCII_BORDER_CHARS;
    return block;
  };
  // Without this mark OpenTUI also hands over every paragraph on its own, and
  // loses the blank lines between them.
  return Object.assign(renderNode, { codeBlockOnly: true });
}

/**
 * Terminal transcript for OpenTUI.
 *
 * Every entry is a margin glyph plus a hanging-indented body: the glyph carries
 * the role (learner, tutor, tool, artifact, notice, error), whitespace carries
 * the grouping, and no entry draws a box. A quiz, a plan or an error hangs a
 * thin rule from its glyph, so its rows read as one thing. Tool activity
 * collapses to one dim line so the lesson itself keeps the reader's attention.
 *
 * Completed rows are keyed by the model's stable TranscriptEntry.id. Reconcile
 * mutates only changed rows, which lets MarkdownRenderable retain parsed tables,
 * code blocks, and stable block state while the active response streams.
 */
export class SacredTranscriptRenderable extends BoxRenderable {
  readonly theme: TuiTheme;
  readonly syntaxStyle: SyntaxStyle;

  private readonly layers = new Map<string, EntryLayer>();
  private readonly empty: TextRenderable;
  private readonly renderNode: MarkdownOptions["renderNode"];
  private readonly highlighter = studyHighlighter();
  /** Whether the learner's band can have half-row edges: it needs a colour of its own and block glyphs. */
  private readonly banded: boolean;
  private orderedIds: string[] = [];
  private columns: number;
  private _tableOptions: MarkdownTableOptions;

  constructor(ctx: RenderContext, options: SacredTranscriptOptions) {
    super(ctx, {
      id: options.id ?? "keating-sacred-transcript",
      width: "100%",
      flexDirection: "column",
      gap: 0,
    });
    this.theme = options.theme;
    this.syntaxStyle = options.syntaxStyle;
    this.renderNode = markdownBlocks(options.theme);
    this.banded = this.hasBand && !options.theme.ascii;
    this.columns = Math.max(20, Math.floor(options.width));
    this._tableOptions = {
      style: "columns",
      widthMode: "content",
      columnFitter: "proportional",
      wrapMode: "word",
      borders: false,
      ...options.tableOptions,
    };
    this.empty = new TextRenderable(ctx, {
      id: `${this.id}:empty`,
      content: options.emptyText ?? TRANSCRIPT_EMPTY_TEXT,
      ...options.theme.type("muted"),
      marginLeft: PAGE_WORDS,
      marginRight: PAGE_MARGIN,
    });
    this.add(this.empty);
    this.reconcile(options.entries ?? [], options.streaming ?? null);
  }

  /** Stable IDs in current visual order, useful for search/jump integrations. */
  get entryIds(): readonly string[] {
    return this.orderedIds;
  }

  get tableOptions(): MarkdownTableOptions {
    return this._tableOptions;
  }

  set tableOptions(options: MarkdownTableOptions) {
    this._tableOptions = { ...options };
    for (const layer of this.layers.values()) {
      if (layer.markdown) layer.markdown.tableOptions = this._tableOptions;
    }
  }

  getEntryRenderable(id: string): BoxRenderable | undefined {
    return this.layers.get(id)?.root;
  }

  getEntryMarkdown(id: string): MarkdownRenderable | undefined {
    return this.layers.get(id)?.markdown;
  }

  /** Every entry and every part of its text, from top to bottom: what a place in the conversation is told by. */
  *blocks(): Generator<Renderable> {
    for (const id of this.orderedIds) {
      const { root, markdown } = this.layers.get(id)!;
      yield root;
      yield* markdown?.getChildren() ?? [];
    }
  }

  /** Lines from the top of an entry to where one of `phrases` first stands in it, trying them in turn; 0 if none is printed as it was written. */
  lineOf(id: string, phrases: readonly string[]): number {
    const root = this.layers.get(id)?.root;
    if (!root) return 0;
    for (const phrase of phrases) {
      for (const text of textsIn(root)) {
        const at = text.plainText.toLowerCase().indexOf(phrase.toLowerCase());
        if (at < 0) continue;
        // OpenTUI counts a line break as one column.
        const column = text.plainText.slice(0, at).split("\n").reduce((sum, line) => sum + sacredTextWidth(line) + 1, -1);
        return rowWithin(root, text) + text.lineInfo.lineStartCols.filter((start) => start <= column).length - 1;
      }
    }
    return 0;
  }

  setViewportWidth(width: number): void {
    const next = Math.max(20, Math.floor(width));
    if (next === this.columns) return;
    this.columns = next;
    for (const layer of this.layers.values()) {
      layer.body.width = this.bodyWidth;
      this.setBody(layer, layer.set);
    }
  }

  update(
    entries: readonly TranscriptEntry[],
    streaming: TranscriptEntry | null = null,
    width = this.columns,
  ): void {
    this.reconcile(entries, streaming, width);
  }

  reconcile(
    entries: readonly TranscriptEntry[],
    streaming: TranscriptEntry | null = null,
    width = this.columns,
  ): void {
    this.setViewportWidth(width);
    const next = reconciledEntries(entries, streaming);
    const retained = new Set(next.map(({ entry }) => entry.id));

    for (const [id, layer] of this.layers) {
      if (retained.has(id)) continue;
      layer.root.destroyRecursively();
      this.layers.delete(id);
    }

    for (const item of next) {
      let layer = this.layers.get(item.entry.id);
      if (layer && (layer.kind !== item.entry.kind || layer.shape !== entryShape(item.entry))) {
        layer.root.destroyRecursively();
        this.layers.delete(item.entry.id);
        layer = undefined;
      }
      if (!layer) {
        layer = this.createLayer(item.entry, item.streaming);
        this.layers.set(item.entry.id, layer);
      } else {
        this.updateLayer(layer, item.entry, item.streaming);
      }
    }

    this.orderedIds = next.map(({ entry }) => entry.id);
    let previous: EntryLayer | undefined;
    for (const [index, id] of this.orderedIds.entries()) {
      const layer = this.layers.get(id);
      if (!layer) continue;
      if (this.getChildren()[index] !== layer.root) this.add(layer.root, index);
      const spacing = previous ? this.spacing(previous, layer) : 0;
      if (layer.root.marginTop !== spacing) layer.root.marginTop = spacing;
      previous = layer;
    }
    this.empty.visible = next.length === 0;
  }

  override destroy(): void {
    if (this.isDestroyed) return;
    for (const child of [...this.getChildren()]) {
      if (!child.isDestroyed) child.destroyRecursively();
    }
    this.layers.clear();
    this.orderedIds = [];
    super.destroy();
  }

  /** A line of words, the same for every entry: from the page's word column to its right margin. */
  private get bodyWidth(): number {
    return Math.max(8, this.columns - PAGE_WORDS - PAGE_MARGIN);
  }

  /** The surface is only known, and so only worth stepping up from, in truecolour. */
  private get hasBand(): boolean {
    return this.theme.profile.design.colorMode === "truecolor";
  }

  /** Runs of one-line activity stay together, the learner's band brings its own air, and everything else breathes. */
  private spacing(above: EntryLayer, below: EntryLayer): number {
    if (above.shape === "line" && below.shape === "line") return 0;
    return this.banded && (above.kind === "user" || below.kind === "user") ? 0 : 1;
  }

  private createLayer(entry: TranscriptEntry, streaming: boolean): EntryLayer {
    const { theme } = this;
    const shape = entryShape(entry);
    const ink = ENTRY_INK[entry.kind];
    const root = entry.kind === "user" && this.banded
      ? new BandRenderable(this.ctx, `${this.id}:entry:${entry.id}`, theme)
      : new BoxRenderable(this.ctx, {
          id: `${this.id}:entry:${entry.id}`,
          width: "100%",
          flexDirection: "row",
          ...(entry.kind === "user" && this.hasBand ? { backgroundColor: theme.ground("raised") } : {}),
        });
    const gutter = new BoxRenderable(this.ctx, {
      id: `${this.id}:gutter:${entry.id}`, width: PAGE_WORDS, flexShrink: 0, flexDirection: "column",
    });
    gutter.add(new TextRenderable(this.ctx, {
      id: `${this.id}:mark:${entry.id}`,
      content: theme.profile.marks[entry.kind].padStart(PAGE_GLYPH + 1),
      ...theme.type(ink, entry.kind === "user" || entry.kind === "assistant"),
      height: 1,
      flexShrink: 0,
      selectable: false,
    }));
    if (shape === "section") {
      gutter.add(new BoxRenderable(this.ctx, {
        id: `${this.id}:rule:${entry.id}`,
        flexGrow: 1,
        width: 1,
        marginLeft: PAGE_GLYPH,
        border: ["left"],
        borderColor: theme.ink(entry.kind === "error" ? "danger" : "rule"),
        ...(theme.ascii ? { customBorderChars: ASCII_BORDER_CHARS } : {}),
      }));
    }
    const body = new BoxRenderable(this.ctx, {
      id: `${this.id}:body-column:${entry.id}`,
      width: this.bodyWidth,
      flexDirection: "column",
    });
    root.add(gutter);
    root.add(body);

    const layer: EntryLayer = { kind: entry.kind, shape, root, body, set: this.sourceOf({ ...entry, streaming }), streaming };
    if (shape === "line") {
      layer.line = new TextRenderable(this.ctx, {
        id: `${this.id}:line:${entry.id}`,
        content: this.lineContent(entry),
        width: "100%",
        wrapMode: entry.kind === "tool" ? "none" : "word",
      });
      body.add(layer.line);
      const muted = theme.type("muted");
      layer.detail = new TextRenderable(this.ctx, {
        id: `${this.id}:detail:${entry.id}`,
        content: cleanDetail(entry.detail),
        fg: muted.fg,
        attributes: muted.attributes | TextAttributes.DIM,
        width: "100%",
        wrapMode: "word",
        visible: !!entry.detail,
      });
      body.add(layer.detail);
    } else {
      if (shape === "section") {
        layer.title = new TextRenderable(this.ctx, {
          id: `${this.id}:title:${entry.id}`,
          content: cleanTitle(entry.title),
          ...theme.type(ink, true),
          width: "100%",
          wrapMode: "word",
        });
        body.add(layer.title);
      }
      layer.markdown = new MarkdownRenderable(this.ctx, {
        id: `${this.id}:body:${entry.id}`,
        content: this.bodyOf(layer.set),
        syntaxStyle: this.syntaxStyle,
        treeSitterClient: this.highlighter,
        fg: theme.ink("text"),
        width: "100%",
        height: "auto",
        conceal: true,
        concealCode: false,
        streaming,
        tableOptions: this._tableOptions,
        renderNode: this.renderNode,
        renderBefore: (buffer) => this.drawCodeRules(layer, buffer),
      });
      // Markdown is styled a moment after it is laid out. The learner just typed
      // these words, so they show as typed until then instead of blinking out.
      if (entry.kind === "user") {
        for (const block of layer.markdown.getChildren()) if (block instanceof CodeRenderable) block.drawUnstyledText = true;
      }
      body.add(layer.markdown);
    }
    return layer;
  }

  private updateLayer(layer: EntryLayer, entry: TranscriptEntry, streaming: boolean): void {
    if (layer.line) {
      layer.line.content = this.lineContent(entry);
      if (layer.detail) {
        layer.detail.content = cleanDetail(entry.detail);
        layer.detail.visible = !!entry.detail;
      }
      return;
    }
    if (layer.title) {
      const title = cleanTitle(entry.title);
      if (layer.title.plainText !== title) layer.title.content = title;
    }
    if (!layer.markdown) return;
    if (streaming && !layer.markdown.streaming) layer.markdown.streaming = true;
    this.setBody(layer, { ...entry, streaming });
    if (!streaming && layer.markdown.streaming) layer.markdown.streaming = false;
    layer.streaming = streaming;
  }

  private sourceOf({ body, detail, streaming }: Pick<BodySource, "body" | "streaming"> & { detail?: string }): BodySource {
    return { body, detail, streaming, columns: this.bodyWidth, links: this.ctx.capabilities?.hyperlinks === true };
  }

  /** Set an entry's Markdown for the page as it is now, if that would change anything. */
  private setBody(layer: EntryLayer, entry: Pick<BodySource, "body" | "streaming"> & { detail?: string }): void {
    if (!layer.markdown) return;
    const next = this.sourceOf(entry);
    const { set } = layer;
    if ((Object.keys(next) as Array<keyof BodySource>).every((key) => next[key] === set[key])) return;
    layer.set = next;
    layer.markdown.content = this.bodyOf(next);
  }

  private bodyOf({ body, detail, streaming, columns, links }: BodySource): string {
    const { profile } = this.theme;
    const set = prepareTerminalMarkdown(body, {
      glyphMode: profile.design.glyphMode, columns, links, ...(streaming ? { caret: streamCaret(profile) } : {}),
    });
    return detail ? `${set}\n\n${quotedDetail(detail)}` : set;
  }

  /** Code draws only its text, so the rule beside it is drawn by the Markdown around it. */
  private drawCodeRules({ markdown }: EntryLayer, buffer: OptimizedBuffer): void {
    const { fg, attributes } = this.theme.type("border");
    for (const block of markdown?.getChildren() ?? []) {
      if (!(block instanceof Renderable) || !ruled.has(block)) continue;
      for (let row = 0; row < block.height; row += 1) {
        buffer.drawText(this.theme.ascii ? "|" : "│", block.screenX - CODE_INDENT, block.screenY + row, fg, undefined, attributes);
      }
    }
  }

  /**
   * One-row entries: a tool call reads "read  path=notes.md", a tool result
   * reads "read completed  first line (+12 lines)", and a short notice keeps
   * its title and message on the same line.
   */
  private lineContent(entry: TranscriptEntry): StyledText {
    const { theme } = this;
    const title = { text: cleanTitle(entry.title), ink: ENTRY_INK[entry.kind] };
    const lines = nonEmptyLines(entry.body.replace(/[\u0000-\u0008\u000b-\u001f\u007f]+/g, " "));
    const quiet = (text: string) => {
      const styled = chromeText(theme, text ? [title, { text: `  ${text}`, ink: "muted" }] : [title]);
      for (const chunk of styled.chunks.slice(1)) chunk.attributes = (chunk.attributes ?? 0) | TextAttributes.DIM;
      return styled;
    };
    if (entry.kind !== "tool") return quiet(lines[0] ?? "");
    const room = Math.max(0, this.bodyWidth - [...title.text].length - 2);
    const more = lines.length > 1 ? ` (+${lines.length - 1} lines)` : "";
    const glyphs = [...(lines[0] ?? "")];
    const summaryRoom = Math.max(0, room - more.length);
    const summary = glyphs.length <= summaryRoom
      ? glyphs.join("")
      : `${glyphs.slice(0, Math.max(0, summaryRoom - 1)).join("")}…`;
    return quiet(`${summary}${more}`);
  }
}
