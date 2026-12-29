/**
 * Applies a Vim normal-mode action to the composer. Kept separate from the key
 * reducer so the reducer stays free of renderables.
 */
import type { VimInputAction } from "../editor-mode.js";

/** The slice of the composer's `GrowingInput` that Vim normal mode drives. */
export interface VimEditableInput {
  moveCursorLeft(): void;
  moveCursorRight(): void;
  moveCursorUp(): void;
  moveCursorDown(): void;
  gotoLineStart(): void;
  gotoLineTextEnd(): void;
  moveWordForward(): void;
  moveWordBackward(): void;
  deleteChar(): void;
  openLine(): void;
  undo(): void;
}

/**
 * Cursor/edit side effects of `action`. Switching modes is the reducer's
 * concern, so `insert` and `escape` do nothing here; `append` first steps past
 * the current character, and `open-line` starts a line under the current one.
 */
export function applyVimEdit(input: VimEditableInput, action: VimInputAction): void {
  switch (action) {
    case "append":
    case "move-right":
      input.moveCursorRight();
      return;
    case "move-left":
      input.moveCursorLeft();
      return;
    case "move-up":
      input.moveCursorUp();
      return;
    case "move-down":
      input.moveCursorDown();
      return;
    case "line-home":
      input.gotoLineStart();
      return;
    case "line-end":
      input.gotoLineTextEnd();
      return;
    case "word-forward":
      input.moveWordForward();
      return;
    case "word-backward":
      input.moveWordBackward();
      return;
    case "delete":
      input.deleteChar();
      return;
    case "open-line":
      input.openLine();
      return;
    case "undo":
      input.undo();
      return;
    case "insert":
    case "escape":
      return;
  }
}
