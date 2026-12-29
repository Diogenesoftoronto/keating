/**
 * The home screen on the page: the logo above what there is to do. What it
 * offers and how it shares the room is decided in `../home.ts`; this mounts it
 * and reports what was chosen. The composer keeps the keyboard throughout, so
 * the arrow keys reach the list through `move` and `choose`.
 */
import { BoxRenderable, SelectRenderableEvents, TextRenderable, type CliRenderer } from "@opentui/core";
import { logoEncoding, planLogo } from "../brand/logo.js";
import { LogoStage } from "../brand/logo-stage.js";
import type { CellEncoding } from "../brand/cells.js";
import { homeLayout, NO_HOME_FACTS, type HomeAction, type HomeFacts, type HomeRow } from "../home.js";
import { FrameRenderable } from "../motion/paint.js";
import type { MotionScheduler } from "../motion/scheduler.js";
import type { TuiPage } from "../page.js";
import { SacredMenuRenderable, menuOption } from "../sacred-menu.js";
import { chromeText, type TuiTheme } from "./theme.js";

export interface HomeScreenDeps {
  theme: TuiTheme;
  motion: MotionScheduler;
}

export class HomeScreen {
  readonly root: BoxRenderable;
  readonly stage: LogoStage;
  /** Runs what was chosen, by key or by click. */
  onChoose: ((action: HomeAction) => void) | null = null;
  /** What it says about the learner may be out of date: it came up again, or something was done in front of it. */
  onStale: (() => void) | null = null;
  private readonly theme: TuiTheme;
  private readonly encoding: CellEncoding;
  private readonly logo: FrameRenderable;
  private readonly menu: SacredMenuRenderable;
  private readonly week: TextRenderable;
  private facts: HomeFacts = { ...NO_HOME_FACTS, now: new Date() };
  private page: Pick<TuiPage, "columns" | "rows"> = { columns: 0, rows: 0 };

  constructor(renderer: CliRenderer, { theme, motion }: HomeScreenDeps) {
    this.theme = theme;
    this.encoding = logoEncoding(theme.profile.design.glyphMode);
    this.root = new BoxRenderable(renderer, {
      id: "keating-open-tui-home",
      width: "100%",
      flexGrow: 1,
      flexShrink: 1,
      flexDirection: "column",
      alignItems: "center",
    });
    this.logo = new FrameRenderable(renderer, {
      id: "keating-open-tui-home-logo",
      painter: theme.painter,
      onMouseDown: () => { this.stage.turn(); },
    });
    this.stage = new LogoStage(this.logo, motion, planLogo(0, 0, this.encoding), theme.profile.design.colorMode);
    this.menu = new SacredMenuRenderable(renderer, { id: "keating-open-tui-home-menu", theme, emphasis: "soft", height: 1, flexShrink: 0 });
    // The learner may start typing at any moment, so a click must not take the composer's focus.
    this.menu.focusable = false;
    this.menu.on(SelectRenderableEvents.ITEM_SELECTED, () => this.choose());
    this.week = new TextRenderable(renderer, { id: "keating-open-tui-home-week", height: 1, marginTop: 1, flexShrink: 0, content: "" });
    this.root.add(this.logo);
    this.root.add(this.menu);
    this.root.add(this.week);
  }

  get visible(): boolean {
    return this.root.visible;
  }

  set visible(value: boolean) {
    if (value === this.root.visible) return;
    this.root.visible = value;
    if (!value) return;
    this.layout();
    this.onStale?.();
  }

  get selected(): HomeRow | null {
    return (this.menu.getSelectedOption()?.value as HomeRow | undefined) ?? null;
  }

  /** Whether Enter would act on the marked row, which is when the marker shows. */
  set armed(value: boolean) {
    this.menu.emphasis = value ? "soft" : "none";
  }

  /** Something may have changed what there is to do. */
  recheck(): void {
    if (this.root.visible) this.onStale?.();
  }

  /** Add to what the screen knows. Facts come from several places, one after another. */
  learn(facts: Partial<HomeFacts>): void {
    this.facts = { ...this.facts, ...facts };
    this.layout();
  }

  setPage(page: Pick<TuiPage, "columns" | "rows">): void {
    this.page = page;
    this.layout();
  }

  move(step: -1 | 1): void {
    if (step < 0) this.menu.moveUp();
    else this.menu.moveDown();
  }

  choose(): void {
    const row = this.selected;
    if (row) this.onChoose?.(row.action);
  }

  private layout(): void {
    if (this.page.columns <= 0 || !this.root.visible) return;
    const { top, logo, stage, rows, list, week } = homeLayout(this.page, this.facts, this.encoding);
    this.root.paddingTop = top;
    this.logo.visible = logo !== null;
    if (logo) this.stage.fit(logo, stage.width, stage.height);
    this.offer(rows);
    this.menu.width = list.width;
    this.menu.height = list.height;
    this.menu.dense = list.dense;
    this.week.visible = week !== null;
    this.week.width = list.width;
    if (week) this.week.content = chromeText(this.theme, week);
  }

  /** Facts arrive one after another; the learner's place in the list survives each of them. */
  private offer(rows: readonly HomeRow[]): void {
    const before = JSON.stringify(this.selected?.action);
    const untouched = this.menu.getSelectedIndex() === 0;
    this.menu.options = rows.map((row) => menuOption(row, row));
    const kept = untouched ? 0 : rows.findIndex((row) => JSON.stringify(row.action) === before);
    this.menu.selectedIndex = Math.max(0, kept);
  }
}
