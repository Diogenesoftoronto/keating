/** Cards from Anki as the web app reads them. The Rust version must say the same. */
import { ankiNoteType, cardSides } from "../../../web/src/keating/anki-card";

export { gapNumbers, plainSides } from "../../../web/src/keating/anki-card";

/** The card that one template of a kind of note makes. */
export function templateSides(names: string[], templates: { question: string; answer: string }[], fields: string[], ord: number) {
  return cardSides(fields, ankiNoteType(names, templates), ord);
}
