import { useMemo, useState, type CSSProperties, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { KeatingGlyph } from "../design-system/glyphs";
import { formatRelativeSessionDate } from "../lib/session-date";
import { shortSubject } from "./SessionLibraryTools";
import { categorize } from "./session-card-visuals";
import { SubjectEmblem } from "./session-emblems/SubjectEmblem";
import type { SessionSections } from "./session-placement";
import type { SessionTreeNode } from "./session-tree";

interface ReadingSection {
  id: string;
  title: string;
  page: number;
  state: string;
  label: string;
  symbol: string;
  mark: string;
}

interface SessionRailProps {
  sections: SessionSections | {
    paper: ReadingSection[];
    expanded: boolean;
    skip?: (index: number) => void;
  };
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
    if ("paper" in sections) return { groups: [], roots: [], activeRootId: undefined };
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


  // One tab stop for the whole rail; arrow keys walk the emblems.
  const tabStop = activeRootId ?? roots[0]?.session.id;
  const walk = (event: KeyboardEvent<HTMLElement>) => {
    const step = { ArrowDown: 1, ArrowUp: -1, Home: -Infinity, End: Infinity }[event.key];
    if (step === undefined) return;
    const items = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-rail-item]")];
    const from = items.indexOf(document.activeElement as HTMLElement);
    if (from < 0) return;
    event.preventDefault();
    items[Math.max(0, Math.min(items.length - 1, from + step))]?.focus();
  };
  const show = (id: string, target: HTMLElement) => {
    const box = target.getBoundingClientRect();
    setTip({ id, top: box.top + box.height / 2, left: box.right + 10 });
  };
  if ("paper" in sections) {
    const tipped = sections.paper.find(row => row.id === tip?.id);
    return <nav aria-label="Paper sections" data-wide={sections.expanded} onKeyDown={walk} onScroll={() => setTip(null)}>
      <div>{sections.paper.map((row, index) => (
        <div className="rd-row" key={row.id} style={{ gridRow: index ? row.page + 1 : 1 }}>
          <a href={"#" + row.id} data-rail-item="" aria-current={activeSessionId === row.id ? "location" : undefined}
            tabIndex={sections.expanded || activeSessionId === row.id ? 0 : -1} aria-label={row.label}
            onPointerEnter={e => show(row.id, e.currentTarget)} onPointerLeave={() => setTip(null)}
            onFocus={e => show(row.id, e.currentTarget)} onBlur={() => setTip(null)}
            onClick={e => { e.preventDefault(); setTip(null); onOpen(row.id); }}>
            <b data-mark={row.mark}>{row.symbol}</b><span>{row.title}<small>{row.state} · p. {row.page}</small></span>
          </a>
          {sections.skip && index < sections.paper.length - 1 && <details>
            <summary aria-label={"Actions for " + row.title}>⋯</summary>
            <button onClick={event => { sections.skip?.(index); event.currentTarget.closest("details")!.open = false; }}>Not for me</button>
          </details>}
        </div>
      ))}</div>
      {tip && tipped && !sections.expanded && createPortal(
        <div className="session-rail__tip rd-tip" aria-hidden="true" style={{ top: tip.top, left: tip.left }}>{tipped.label}</div>, document.body)}
    </nav>;
  }
  if (!roots.length) return null;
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
                  onPointerEnter={(event) => show(id, event.currentTarget)}
                  onPointerLeave={() => setTip(null)}
                  onFocus={(event) => show(id, event.currentTarget)}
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
