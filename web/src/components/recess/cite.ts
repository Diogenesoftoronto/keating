import { withoutCitations } from "../../keating/habits/recess-lesson";
import "./cite.css";

/** What a bubble says, without the citations that a quote leaves out: they are plain text, or buttons where the page can follow them. */
function said(bubble: HTMLElement): string {
  const copy = bubble.cloneNode(true) as HTMLElement;
  for (const cited of copy.querySelectorAll(".rd-cite, .cb-cite, .cb-cite-missing")) cited.remove();
  return withoutCitations(copy.textContent ?? "").replace(/\s+/g, " ").replace(/ (?=[.,;:!?])/g, "").toLowerCase();
}

/**
 * Scrolls the chat to the tutor's words behind a question and marks their bubble for a moment. False when
 * they are not on the page any more.
 */
export function citeInChat(host: HTMLElement, quote: string, calm: boolean): boolean {
  // Probe with the longest run of plain words: maths renders differently on the page than in the quote.
  const runs = quote.split(/[^\p{L}\p{N}'’ -]+/u).map(part => part.trim().replace(/\s+/g, " ")).filter(part => part.split(" ").length >= 2);
  const probe = (runs.sort((a, b) => b.length - a.length)[0] ?? quote).toLowerCase().slice(0, 60);
  const bubble = [...host.querySelectorAll<HTMLElement>(".keating-bubble")].reverse()
    .find(node => said(node).includes(probe));
  if (!bubble) return false;
  // Top of the view: a game's strip covers the bottom of the thread.
  bubble.scrollIntoView({ block: "start", behavior: calm ? "auto" : "smooth" });
  bubble.classList.remove("recess-cited");
  void bubble.offsetWidth;
  bubble.classList.add("recess-cited");
  window.setTimeout(() => bubble.classList.remove("recess-cited"), 2600);
  return true;
}
