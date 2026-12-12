import { useMemo, useState, type CSSProperties, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { KeatingGlyph } from "../design-system/glyphs";
import { formatRelativeSessionDate } from "../lib/session-date";
import { shortSubject } from "./SessionLibraryTools";
import { categorize } from "./session-card-visuals";
import { SubjectEmblem } from "./session-emblems/SubjectEmblem";
import type { SessionSections } from "./session-placement";
import type { SessionTreeNode } from "./session-tree";

interface SessionRailProps {
  sections: SessionSections;
  activeSessionId?: string;
  onOpen: (id: string) => void;
}

interface RailGroup {
  key: "pinned" | "recent" | "earlier";
  label: string;
  roots: SessionTreeNode[];
}

interface RailTip {
  id: string;
  top: number;
  left: number;
}

function holds(node: SessionTreeNode, id: string): boolean {
  return node.session.id === id || node.children.some((child) => holds(child, id));
}

function forkCount(node: SessionTreeNode): number {
  return node.children.reduce((total, child) => total + 1 + forkCount(child), 0);
}

/**
 * The collapsed session panel: one subject emblem per session family, pinned
 * first, then recent. Forks stay behind their root; the open family is marked
 * in its subject's colour. Hover or focus shows the title beside the rail.
 */
export function SessionRail({ sections, activeSessionId, onOpen }: SessionRailProps) {
  const [tip, setTip] = useState<RailTip | null>(null);
  const { groups, roots, activeRootId } = useMemo(() => {
    const current = activeSessionId
      ? [...sections.pinned, ...sections.recent, ...sections.earlier].find((root) => holds(root, activeSessionId))
      : undefined;
    // Earlier stays out of the rail, except for the family that is open now.
    const earlier = current && sections.earlier.includes(current) ? [current] : [];
    const all: RailGroup[] = [
      { key: "pinned", label: "Pinned sessions", roots: sections.pinned },
      { key: "recent", label: "Recent sessions", roots: sections.recent },
      { key: "earlier", label: "Open session", roots: earlier },
    ];
    const shown = all.filter((group) => group.roots.length > 0);
    return { groups: shown, roots: shown.flatMap((group) => group.roots), activeRootId: current?.session.id };
  }, [sections, activeSessionId]);
  if (!roots.length) return null;

  // One tab stop for the whole rail; arrow keys walk the emblems.
  const tabStop = activeRootId ?? roots[0].session.id;
  const walk = (event: KeyboardEvent<HTMLElement>) => {
    const step = { ArrowDown: 1, ArrowUp: -1, Home: -Infinity, End: Infinity }[event.key];
    if (step === undefined) return;
    const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button[data-rail-item]")];
    const from = items.indexOf(document.activeElement as HTMLButtonElement);
    if (from < 0) return;
    event.preventDefault();
    items[Math.max(0, Math.min(items.length - 1, from + step))]?.focus();
  };
  const tipped = tip ? roots.find((root) => root.session.id === tip.id) : undefined;

  return (
    <nav className="session-rail" aria-label="Open a session" onKeyDown={walk} onScroll={() => setTip(null)}>
      {groups.map((group) => (
        <ul key={group.key} className="session-rail__group" aria-label={group.label}>
          {group.key === "pinned" ? (
            <li className="session-rail__mark" aria-hidden="true"><KeatingGlyph name="bookmark" size={11} /></li>
          ) : null}
          {group.roots.map((root) => {
            const { id, title } = root.session;
            const subject = categorize(title);
            const show = (target: HTMLElement) => {
              const box = target.getBoundingClientRect();
              setTip({ id, top: box.top + box.height / 2, left: box.right + 10 });
            };
            return (
              <li key={id}>
                <button
                  type="button"
                  className="session-rail__item"
                  data-rail-item=""
                  aria-label={`Open session ${title}`}
                  aria-current={id === activeRootId ? "true" : undefined}
                  tabIndex={id === tabStop ? 0 : -1}
                  style={{ "--session-accent": subject.accent } as CSSProperties}
                  onClick={() => { if (id !== activeSessionId) onOpen(id); }}
                  onPointerEnter={(event) => show(event.currentTarget)}
                  onPointerLeave={() => setTip(null)}
                  onFocus={(event) => show(event.currentTarget)}
                  onBlur={() => setTip(null)}
                >
                  <SubjectEmblem subject={subject} />
                </button>
              </li>
            );
          })}
        </ul>
      ))}
      {tip && tipped ? createPortal(<RailTipCard root={tipped} pinned={sections.pinned.includes(tipped)} tip={tip} />, document.body) : null}
    </nav>
  );
}

/** Says which session an emblem stands for; the button itself already carries the name for assistive tech. */
function RailTipCard({ root, pinned, tip }: { root: SessionTreeNode; pinned: boolean; tip: RailTip }) {
  const forks = forkCount(root);
  const facts = [
    shortSubject(categorize(root.session.title)),
    formatRelativeSessionDate(root.session.lastModified, { today: "time" }),
    forks ? `${forks} ${forks === 1 ? "fork" : "forks"}` : "",
    pinned ? "Pinned" : "",
  ].filter(Boolean);
  return (
    <div className="session-rail__tip" aria-hidden="true" style={{ top: tip.top, left: tip.left }}>
      <span>{root.session.title}</span>
      <span>{facts.join(" · ")}</span>
    </div>
  );
}
