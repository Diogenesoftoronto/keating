import {
  BoxRenderable,
  MouseButton,
  RenderableEvents,
  SelectRenderableEvents,
  TextRenderable,
  type CliRenderer,
  type KeyEvent,
  type MouseEvent,
} from "@opentui/core";
import type { ChromeSpan } from "./chrome.js";
import { ASCII_BORDER_CHARS, chromeText, type TuiTheme } from "./host/theme.js";
import { PAGE_GLYPH, PAGE_WORDS } from "./page.js";
import { SacredMenuRenderable, menuOption, type SacredMenuRow } from "./sacred-menu.js";
import { asciiText, sacredTruncateText } from "./sacred.js";

export type SacredSidebarFocusArea = "navigation" | "sessions";
export type SacredSidebarFocusTarget = SacredSidebarFocusArea | "resize";
export type SacredSidebarFocusEscapeDirection = "forward" | "backward";

export interface SacredSidebarNavigationItem {
  id: string;
  label: string;
  /** Keyboard shortcut shown flush right, e.g. ":p". Omit when there is none. */
  hint?: string;
}

/**
 * `row` is presentation only. The opaque `value` is retained separately and is
 * never derived from, truncated with, or compared to what the row says.
 */
export interface SacredSidebarSession<T> {
  row: SacredMenuRow;
  value: T;
}

/** Something that happened in this session: a mark and a few words. */
export interface SacredSidebarEvent {
  mark: string;
  label: string;
}

export interface SacredSidebarOptions<T> {
  id?: string;
  theme: TuiTheme;
  width: number;
  minWidth?: number;
  maxWidth?: number;
  visible?: boolean;
  /** Who is learning: one quiet line at the top of the panel. */
  identity: string;
  navigation: readonly SacredSidebarNavigationItem[];
  sessions: readonly SacredSidebarSession<T>[];
  activity?: readonly SacredSidebarEvent[];
  onNavigationSelection?: (item: SacredSidebarNavigationItem) => void;
  onNavigate?: (item: SacredSidebarNavigationItem) => void;
  onSessionSelection?: (value: T) => void;
  onSessionActivate?: (value: T) => void;
  /** Mirrors pointer and keyboard focus into the host's logical focus model. */
  onFocusChange?: (target: SacredSidebarFocusTarget | null) => void;
  /** Lets Tab leave the two sidebar lists instead of trapping keyboard focus. */
  onFocusEscape?: (direction: SacredSidebarFocusEscapeDirection) => void;
  /** Receives a bounded request. The host decides whether and how to apply it. */
  onResizeRequest?: (requestedWidth: number) => void;
}

const HEADINGS = { navigation: "Actions", sessions: "Sessions", recent: "Recent" } as const;
/** Rows kept for what happened lately, so the lists above never move. */
const RECENT_ROWS = 3;
/** The resize handle: the panel's right rule and one cell to catch the pointer with. */
const HANDLE = 2;

interface DragState {
  originX: number;
  originWidth: number;
}

interface OpenTuiMouseCapture {
  setCapturedRenderable?: (renderable?: BoxRenderable) => void;
}

/**
 * An additive, host-agnostic side panel composed from OpenTUI imperative
 * renderables. Add `root` to the desired host container after construction.
 *
 * The panel draws no box of its own: the resize handle on its right edge is
 * the only rule between it and the page, sections are separated by blank rows,
 * and its words hang from the same columns as the page's. A filled row appears
 * only in the list that has the keyboard; the open session keeps its dot.
 */
export class SacredSidebar<T> {
  readonly root: BoxRenderable;
  readonly navigationSelect: SacredMenuRenderable;
  readonly sessionSelect: SacredMenuRenderable;
  readonly resizeHandle: BoxRenderable;

  private readonly renderer: CliRenderer;
  private readonly options: SacredSidebarOptions<T>;
  private readonly theme: TuiTheme;
  private readonly minWidth: number;
  private readonly maxWidth: number;
  private readonly identityText: TextRenderable;
  private readonly headings: Readonly<Record<SacredSidebarFocusArea, TextRenderable>>;
  private readonly noSessions: TextRenderable;
  private readonly activityText: TextRenderable;
  private readonly handleGlyph: TextRenderable;
  private navigationItems: readonly SacredSidebarNavigationItem[] = [];
  private sessionItems: readonly SacredSidebarSession<T>[] = [];
  private identity: string;
  private activity: readonly SacredSidebarEvent[];
  private widthValue: number;
  private destroyed = false;
  private dragState: DragState | null = null;
  private readonly keyListener: (key: KeyEvent) => void;

  constructor(renderer: CliRenderer, options: SacredSidebarOptions<T>) {
    const { theme } = options;
    this.renderer = renderer;
    this.options = options;
    this.theme = theme;
    this.minWidth = Math.max(12, Math.round(options.minWidth ?? 20));
    this.maxWidth = Math.max(this.minWidth, Math.round(options.maxWidth ?? 64));
    this.widthValue = this.clampWidth(options.width);
    this.identity = options.identity;
    this.activity = options.activity ?? [];

    const id = options.id ?? "sacred-sidebar";
    const surface = theme.ground("surface");
    const text = (name: string, rest: { height?: number; marginTop?: number } = {}) => new TextRenderable(renderer, {
      id: `${id}-${name}`, width: "100%", height: 1, flexShrink: 0, content: "", selectable: false, wrapMode: "none", ...rest,
    });

    this.root = new BoxRenderable(renderer, {
      id,
      width: this.widthValue,
      height: "100%",
      flexShrink: 0,
      position: "relative",
      overflow: "hidden",
      visible: options.visible ?? true,
      backgroundColor: surface,
    });
    const content = new BoxRenderable(renderer, {
      id: `${id}-content`, width: "100%", height: "100%", flexDirection: "column", paddingRight: HANDLE + 1,
    });

    this.identityText = text("identity");
    this.headings = { navigation: text("navigation-heading", { marginTop: 1 }), sessions: text("sessions-heading", { marginTop: 1 }) };
    const menu = (name: string) => new SacredMenuRenderable(renderer, {
      id: `${id}-${name}`, theme, emphasis: "none", marginLeft: PAGE_GLYPH, flexShrink: 0,
    });
    this.navigationSelect = menu("navigation-select");
    this.sessionSelect = menu("session-select");
    this.sessionSelect.flexGrow = 1;
    this.sessionSelect.flexShrink = 1;
    this.sessionSelect.minHeight = 2;
    this.noSessions = text("no-sessions");
    const recent = text("activity-heading", { marginTop: 1 });
    this.activityText = text("activity", { height: RECENT_ROWS });

    this.resizeHandle = new BoxRenderable(renderer, {
      id: `${id}-resize-handle`,
      position: "absolute",
      top: 0,
      right: 0,
      width: HANDLE,
      height: "100%",
      zIndex: 1,
      focusable: true,
      border: ["left"],
      ...(theme.ascii ? { customBorderChars: ASCII_BORDER_CHARS } : {}),
      borderColor: theme.ink("rule"),
      focusedBorderColor: theme.ink("focus"),
      alignItems: "center",
      justifyContent: "center",
      onMouseDown: (event) => this.beginDrag(event),
      onMouseUp: (event) => this.endDrag(event),
      onMouseDrag: (event) => this.drag(event),
      onMouseDragEnd: (event) => this.endDrag(event),
    });
    this.handleGlyph = new TextRenderable(renderer, {
      id: `${id}-resize-glyph`,
      width: 1,
      height: 1,
      content: theme.ascii ? "|" : "┊",
      ...theme.type("border"),
      selectable: false,
      onMouseDown: (event) => this.beginDrag(event),
      onMouseUp: (event) => this.endDrag(event),
      onMouseDrag: (event) => this.drag(event),
      onMouseDragEnd: (event) => this.endDrag(event),
    });
    this.resizeHandle.add(this.handleGlyph);

    for (const part of [
      this.identityText,
      this.headings.navigation, this.navigationSelect,
      this.headings.sessions, this.sessionSelect, this.noSessions,
      recent, this.activityText,
    ]) content.add(part);
    this.root.add(content);
    this.root.add(this.resizeHandle);

    this.navigationSelect.on(SelectRenderableEvents.SELECTION_CHANGED, () => {
      const item = this.selectedNavigationItem;
      if (item) this.options.onNavigationSelection?.(item);
    });
    this.navigationSelect.on(SelectRenderableEvents.ITEM_SELECTED, () => {
      const item = this.selectedNavigationItem;
      if (item) this.options.onNavigate?.(item);
    });
    this.sessionSelect.on(SelectRenderableEvents.SELECTION_CHANGED, () => {
      const selected = this.selectedSession;
      if (selected) this.options.onSessionSelection?.(selected.value);
    });
    this.sessionSelect.on(SelectRenderableEvents.ITEM_SELECTED, () => {
      const selected = this.selectedSession;
      if (selected) this.options.onSessionActivate?.(selected.value);
    });
    for (const [area, list] of [["navigation", this.navigationSelect], ["sessions", this.sessionSelect]] as const) {
      list.on(RenderableEvents.FOCUSED, () => {
        this.paintFocus(area);
        this.options.onFocusChange?.(area);
      });
      list.on(RenderableEvents.BLURRED, () => {
        this.paintFocus(null);
        this.options.onFocusChange?.(null);
      });
    }
    this.resizeHandle.on(RenderableEvents.FOCUSED, () => {
      this.handleGlyph.fg = this.theme.ink("focus");
      this.options.onFocusChange?.("resize");
    });
    this.resizeHandle.on(RenderableEvents.BLURRED, () => {
      this.handleGlyph.fg = this.theme.ink("border");
      this.options.onFocusChange?.(null);
    });

    this.keyListener = (key) => this.handleKey(key);
    renderer.keyInput.on("keypress", this.keyListener);

    recent.content = this.heading(HEADINGS.recent, false);
    this.noSessions.content = chromeText(theme, [{ text: `${" ".repeat(PAGE_WORDS)}None saved yet`, ink: "muted" }]);
    this.setNavigation(options.navigation);
    this.setSessions(options.sessions);
    this.paintIdentity();
    this.paintActivity();
    this.paintFocus(null);
  }

  get width(): number {
    return this.widthValue;
  }

  get visible(): boolean {
    return this.root.visible;
  }

  get isDestroyed(): boolean {
    return this.destroyed;
  }

  get focusedArea(): SacredSidebarFocusArea | null {
    if (this.navigationSelect.focused) return "navigation";
    if (this.sessionSelect.focused) return "sessions";
    return null;
  }

  get selectedNavigationItem(): SacredSidebarNavigationItem | null {
    return this.navigationItems[this.navigationSelect.getSelectedIndex()] ?? null;
  }

  get selectedSession(): SacredSidebarSession<T> | null {
    return this.sessionItems[this.sessionSelect.getSelectedIndex()] ?? null;
  }

  setVisible(visible: boolean): void {
    if (this.destroyed) return;
    if (!visible) {
      this.navigationSelect.blur();
      this.sessionSelect.blur();
      this.resizeHandle.blur();
      this.releaseMouseCapture();
      this.dragState = null;
    }
    this.root.visible = visible;
  }

  /** Blank rows above the panel, so its first line sits on the header's. */
  setMargin(rows: number): void {
    if (!this.destroyed) this.root.paddingTop = rows;
  }

  setWidth(width: number): number {
    if (this.destroyed) return this.widthValue;
    this.widthValue = this.clampWidth(width);
    this.root.width = this.widthValue;
    this.paintIdentity();
    this.paintActivity();
    return this.widthValue;
  }

  /**
   * Report a bounded width request without applying it to the sidebar. This
   * keeps drag math independent of the host's split-pane or terminal layout.
   */
  requestWidth(width: number): number {
    const requestedWidth = this.clampWidth(width);
    if (!this.destroyed) this.options.onResizeRequest?.(requestedWidth);
    return requestedWidth;
  }

  focusNavigation(): void {
    if (this.destroyed || !this.visible) return;
    this.navigationSelect.focus();
  }

  focusSessions(): void {
    if (this.destroyed || !this.visible || this.sessionItems.length === 0) return;
    this.sessionSelect.focus();
  }

  setIdentity(identity: string): void {
    if (this.destroyed) return;
    this.identity = identity;
    this.paintIdentity();
  }

  setNavigation(items: readonly SacredSidebarNavigationItem[]): void {
    if (this.destroyed) return;
    this.navigationItems = [...items];
    this.navigationSelect.height = Math.max(1, items.length);
    this.navigationSelect.options = items.map((item) => menuOption({ label: item.label, hint: item.hint }, item.id));
  }

  setSessions(sessions: readonly SacredSidebarSession<T>[]): void {
    if (this.destroyed) return;
    const selected = this.selectedSession;
    this.sessionItems = [...sessions];
    this.sessionSelect.options = sessions.map(({ row }, index) => menuOption(row, index));
    this.sessionSelect.visible = sessions.length > 0;
    this.noSessions.visible = sessions.length === 0;
    if (!selected) return;
    // The options setter preserves an index, not identity. Restore the exact
    // opaque value without emitting a false selection change on mere reorder.
    const retained = sessions.findIndex(({ value }) => Object.is(value, selected.value));
    if (retained >= 0) this.sessionSelect.selectedIndex = retained;
  }

  setActivity(activity: readonly SacredSidebarEvent[]): void {
    if (this.destroyed) return;
    this.activity = activity;
    this.paintActivity();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.dragState = null;
    this.releaseMouseCapture();
    this.renderer.keyInput.off("keypress", this.keyListener);
    this.navigationSelect.removeAllListeners();
    this.sessionSelect.removeAllListeners();
    this.resizeHandle.removeAllListeners();
    if (this.root.parent) this.root.parent.remove(this.root);
    this.root.destroyRecursively();
  }

  private clampWidth(width: number): number {
    const finite = Number.isFinite(width) ? Math.round(width) : this.minWidth;
    return Math.min(this.maxWidth, Math.max(this.minWidth, finite));
  }

  /** Words fitted between the word column and the handle. */
  private fit(value: string): string {
    return sacredTruncateText(value, Math.max(1, this.widthValue - PAGE_WORDS - HANDLE - 1), this.theme.profile.design.glyphMode);
  }

  private heading(label: string, focused: boolean) {
    return chromeText(this.theme, [{ text: `${" ".repeat(PAGE_WORDS)}${label}`, ink: focused ? "accent" : "muted", bold: focused }]);
  }

  private paintIdentity(): void {
    this.identityText.content = chromeText(this.theme, [{ text: `${" ".repeat(PAGE_WORDS)}${this.fit(this.identity)}`, ink: "text", bold: true }]);
  }

  private paintActivity(): void {
    const events = this.activity.slice(0, RECENT_ROWS);
    this.activityText.content = chromeText(this.theme, events.length === 0
      ? [{ text: `${" ".repeat(PAGE_WORDS)}Nothing yet`, ink: "muted" }]
      : events.flatMap(({ mark, label }, index): ChromeSpan[] => [
          { text: `${index > 0 ? "\n" : ""}${(this.theme.ascii ? asciiText(mark) : mark).padStart(PAGE_GLYPH + 1)} `, ink: "border" },
          { text: this.fit(label), ink: "muted" },
        ]));
  }

  private paintFocus(area: SacredSidebarFocusArea | null): void {
    if (this.destroyed) return;
    this.headings.navigation.content = this.heading(HEADINGS.navigation, area === "navigation");
    this.headings.sessions.content = this.heading(HEADINGS.sessions, area === "sessions");
    this.navigationSelect.emphasis = area === "navigation" ? "focus" : "none";
    this.sessionSelect.emphasis = area === "sessions" ? "focus" : "none";
  }

  private handleKey(key: KeyEvent): void {
    const currentArea = this.focusedArea;
    if (this.destroyed || !this.visible || !currentArea) return;
    const name = key.name.toLowerCase();
    const hasSessions = this.sessionItems.length > 0;
    if (name === "tab") {
      key.preventDefault();
      key.stopPropagation();
      if (!key.shift && currentArea === "navigation" && hasSessions) this.focusSessions();
      else if (key.shift && currentArea === "sessions") this.focusNavigation();
      else {
        const direction = key.shift ? "backward" : "forward";
        if (this.options.onFocusEscape) this.options.onFocusEscape(direction);
        else if (direction === "forward" || !hasSessions) this.focusNavigation();
        else this.focusSessions();
      }
      return;
    }
    const moveToSessions = name === "right" && currentArea === "navigation" && hasSessions;
    const moveToNavigation = name === "left" && currentArea === "sessions";
    if (!moveToSessions && !moveToNavigation) return;
    key.preventDefault();
    key.stopPropagation();
    if (moveToSessions) this.focusSessions();
    else this.focusNavigation();
  }

  private beginDrag(event: MouseEvent): void {
    if (event.button !== MouseButton.LEFT || this.destroyed) return;
    this.resizeHandle.focus();
    this.dragState = { originX: event.x, originWidth: this.widthValue };
    // OpenTUI exposes drag callbacks but only captures after its first drag
    // frame. Capture on pointer-down so a fast move beyond the narrow target
    // still reports the complete requested width.
    (this.renderer as unknown as OpenTuiMouseCapture).setCapturedRenderable?.(this.resizeHandle);
    event.preventDefault();
    event.stopPropagation();
  }

  private drag(event: MouseEvent): void {
    if (!this.dragState || this.destroyed) return;
    this.requestWidth(this.dragState.originWidth + event.x - this.dragState.originX);
    event.preventDefault();
    event.stopPropagation();
  }

  private endDrag(event: MouseEvent): void {
    if (!this.dragState) return;
    this.dragState = null;
    event.preventDefault();
    event.stopPropagation();
  }

  private releaseMouseCapture(): void {
    (this.renderer as unknown as OpenTuiMouseCapture).setCapturedRenderable?.(undefined);
  }
}

export function createSacredSidebar<T>(renderer: CliRenderer, options: SacredSidebarOptions<T>): SacredSidebar<T> {
  return new SacredSidebar(renderer, options);
}
