import { ScrollBoxRenderable, type RenderContext, type ScrollBoxOptions } from "@opentui/core";
import type { TuiTheme } from "./theme.js";

/**
 * A scroll box that shows a thumb and no track. ASCII has no glyph for a thumb,
 * so there the bar stays away and the keys named on screen have to do.
 */
export function createScrollBox(ctx: RenderContext, theme: TuiTheme, options: ScrollBoxOptions): ScrollBoxRenderable {
  const surface = theme.ground("surface");
  const box = new ScrollBoxRenderable(ctx, {
    scrollY: true,
    scrollX: false,
    ...options,
    verticalScrollbarOptions: {
      visible: false,
      showArrows: false,
      trackOptions: { backgroundColor: surface, foregroundColor: theme.ink("rule") },
    },
  });
  // Setting a bar by hand is what stops OpenTUI from showing it when the content overflows,
  // which before the first layout everything seems to do.
  box.horizontalScrollBar.visible = false;
  if (theme.ascii) box.verticalScrollBar.visible = false;
  return box;
}
