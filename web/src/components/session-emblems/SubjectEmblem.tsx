import type { CSSProperties } from "react";
import type { CategoryKey, CategoryMeta } from "../session-card-visuals";
import manifest from "./manifest.json";
import sheet from "./sheet.webp";
import "./subject-emblem.css";

/** Tile index of each subject in `sheet.webp`. Rebuild both with web/scripts/generate-subject-emblems.mjs. */
const TILE_INDEX = new Map(manifest.subjects.map((key, index) => [key as CategoryKey, index]));

export function hasSubjectEmblem(key: CategoryKey) {
  return TILE_INDEX.has(key);
}

interface SubjectEmblemProps {
  subject: CategoryMeta;
  /** Edge of the whole emblem in px. */
  size?: number;
  /** Drop the tinted tile and show only the figure, for tight spots such as chips. */
  bare?: boolean;
}

/**
 * The small figure that stands for a subject: a toy microscope for science,
 * an abacus for math. Decorative; the subject's name is always written beside it.
 */
export function SubjectEmblem({ subject, size = 36, bare = false }: SubjectEmblemProps) {
  const index = TILE_INDEX.get(subject.key) ?? TILE_INDEX.get("general") ?? 0;
  const art = bare ? size : Math.round(size * 0.82);
  const figure: CSSProperties = {
    width: art,
    height: art,
    backgroundImage: `url("${sheet}")`,
    backgroundSize: `${manifest.columns * art}px ${manifest.rows * art}px`,
    backgroundPosition: `${-(index % manifest.columns) * art}px ${-Math.floor(index / manifest.columns) * art}px`,
  };
  return (
    <span
      className="subject-emblem"
      data-subject={subject.key}
      data-bare={bare || undefined}
      aria-hidden="true"
      style={{ "--emblem-accent": subject.accent, width: size, height: size } as CSSProperties}
    >
      <span className="subject-emblem__figure" style={figure} />
    </span>
  );
}
