import type { Help } from "../evidence.js";

/**
 * What came into view while a question was waiting for its answer. An answer
 * given after looking at the code, the map, the files or the tutor is still
 * worth giving, but it shows something else than one given from memory.
 */
export class HelpLog {
  readonly #waiting = new Map<string, Help>();
  #inView = false;

  /** Says whether something that explains the code is on screen now. */
  see(inView: boolean): void {
    this.#inView = inView;
    if (inView) for (const [id, help] of this.#waiting) this.#waiting.set(id, { ...help, materialVisible: true });
  }

  /** A question comes on screen. Coming back to it does not undo what was seen since the first time. */
  ask(id: string): void {
    if (!this.#waiting.has(id)) this.#waiting.set(id, { hintShown: false, materialVisible: this.#inView });
  }

  hint(id: string): void {
    this.#waiting.set(id, { ...this.since(id), hintShown: true });
  }

  /** The answer itself was shown, so giving it back says nothing yet. */
  reveal(id: string): void {
    this.#waiting.set(id, { ...this.since(id), materialVisible: true });
  }

  /** What helped since the question was first shown. */
  since(id: string): Help {
    return this.#waiting.get(id) ?? { hintShown: false, materialVisible: this.#inView };
  }

  /** The question was answered. What comes into view from now on is no help with it. */
  settle(id: string): void {
    this.#waiting.delete(id);
  }
}

export const wasHelped = (help: Help): boolean => help.hintShown || help.materialVisible;
