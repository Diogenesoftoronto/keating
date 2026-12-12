import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import {
  resolveSessionDropTarget,
  sessionDropVerb,
  type DropZoneBox,
  type PinnedFamilyBox,
  type SessionDropTarget,
  type SessionDropVerb,
  type SessionSection,
} from "./session-placement";

/** A press becomes a drag after this much travel, so a click still opens the session. */
const DRAG_DISTANCE_PX = 6;
/** Dragging within this distance of the list's top or bottom edge scrolls it. */
const SCROLL_EDGE_PX = 40;
const SCROLL_STEP_PX = 14;
/** Leaving the panel sideways by more than this cancels the drop. */
const PANEL_REACH_PX = 56;

export interface SessionDrag {
  id: string;
  from: SessionSection;
  target: SessionDropTarget | null;
  /** What letting go would do; null when the drop changes nothing. */
  verb: SessionDropVerb | null;
  /** Insertion line inside Pinned, in px from the top of the tree. */
  lineTop: number | null;
}

interface SessionDragOptions {
  treeRef: RefObject<HTMLElement | null>;
  scrollRef: RefObject<HTMLElement | null>;
  panelRef: RefObject<HTMLElement | null>;
  enabled: boolean;
  /** Section of a root session, read at press time. */
  sectionOf: (id: string) => SessionSection | undefined;
  /** Position of a root session in Pinned, or -1. */
  pinnedPosition: (id: string) => number;
  onDrop: (id: string, target: SessionDropTarget) => void;
}

function sameTarget(left: SessionDropTarget | null, right: SessionDropTarget | null) {
  if (!left || !right) return left === right;
  return left.section === right.section && (left.section !== "pinned" || left.index === (right as { index: number }).index);
}

/**
 * Pointer dragging for root rows of the session tree. The tree marks its
 * sections with `data-drop-zone`, each row with `data-family` (its root id)
 * and draggable roots with `data-drag-root`. Touch keeps scrolling; pin and
 * move stay available as buttons and keys.
 */
export function useSessionDrag(options: SessionDragOptions) {
  const [drag, setDrag] = useState<SessionDrag | null>(null);
  const live = useRef(options);
  live.current = options;
  const stop = useRef<(() => void) | null>(null);
  const point = useRef({ x: 0, y: 0 });
  const ghost = useRef<HTMLElement | null>(null);
  const placeGhost = useCallback(() => {
    if (ghost.current) ghost.current.style.transform = `translate3d(${point.current.x + 14}px, ${point.current.y + 10}px, 0)`;
  }, []);
  const ghostRef = useCallback((node: HTMLElement | null) => {
    ghost.current = node;
    placeGhost();
  }, [placeGhost]);
  useEffect(() => () => stop.current?.(), []);
  // Picking a row up can add a drop slot and move the sections. Measure again before that paints,
  // or a pointer that has stopped moving would keep the target it had before the layout changed.
  const remeasure = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    if (drag) remeasure.current?.();
  });

  const onPointerDown = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const { enabled, sectionOf } = live.current;
    if (!enabled || event.button !== 0 || event.pointerType === "touch") return;
    const pressed = event.target instanceof Element ? event.target : null;
    const row = pressed?.closest<HTMLElement>("[data-drag-root]");
    // Only the row's own surface drags; its buttons, rename field and delete prompt keep the pointer.
    if (!row || !pressed?.closest(".session-entry__open")) return;
    const id = row.dataset.dragRoot ?? "";
    const from = sectionOf(id);
    if (!from) return;
    stop.current?.();
    const start = { x: event.clientX, y: event.clientY };
    let current: SessionDrag | null = null;
    let frame = 0;
    const { cursor, userSelect } = document.body.style;

    const measure = (): SessionDrag => {
      const { treeRef, panelRef, pinnedPosition } = live.current;
      const tree = treeRef.current;
      const panel = panelRef.current?.getBoundingClientRect();
      const idle: SessionDrag = { id, from, target: null, verb: null, lineTop: null };
      if (!tree || !panel || point.current.x < panel.left - PANEL_REACH_PX || point.current.x > panel.right + PANEL_REACH_PX) return idle;
      const zones: DropZoneBox[] = [];
      const families: PinnedFamilyBox[] = [];
      let pinnedTop = 0;
      for (const zone of tree.querySelectorAll<HTMLElement>("[data-drop-zone]")) {
        const box = zone.getBoundingClientRect();
        const section = zone.dataset.dropZone as SessionSection;
        zones.push({ section, top: box.top, bottom: box.bottom });
        if (section !== "pinned") continue;
        pinnedTop = (zone.querySelector("ul") ?? zone).getBoundingClientRect().top;
        for (const member of zone.querySelectorAll<HTMLElement>("[data-family]")) {
          const rect = member.getBoundingClientRect();
          const family = families.find((entry) => entry.id === member.dataset.family);
          if (family) family.bottom = Math.max(family.bottom, rect.bottom);
          else families.push({ id: member.dataset.family ?? "", top: rect.top, bottom: rect.bottom });
        }
      }
      const target = resolveSessionDropTarget(point.current.y, zones, families, id);
      if (!target) return idle;
      const position = pinnedPosition(id);
      const verb = sessionDropVerb(from, target, position < 0 ? undefined : position);
      let lineTop: number | null = null;
      if (verb && target.section === "pinned") {
        const others = families.filter((family) => family.id !== id);
        if (others.length) {
          const edge = target.index < others.length ? others[target.index].top : others[others.length - 1].bottom;
          lineTop = edge - tree.getBoundingClientRect().top;
        } else if (families.length) lineTop = pinnedTop - tree.getBoundingClientRect().top;
      }
      return { id, from, target, verb, lineTop };
    };
    const update = () => {
      const next = measure();
      if (current && sameTarget(current.target, next.target) && current.verb === next.verb && current.lineTop === next.lineTop) return;
      current = next;
      setDrag(next);
    };
    const scroll = () => {
      frame = requestAnimationFrame(scroll);
      const list = live.current.scrollRef.current;
      if (!list) return;
      const box = list.getBoundingClientRect();
      const before = list.scrollTop;
      if (point.current.y < box.top + SCROLL_EDGE_PX) list.scrollTop -= SCROLL_STEP_PX;
      else if (point.current.y > box.bottom - SCROLL_EDGE_PX) list.scrollTop += SCROLL_STEP_PX;
      if (list.scrollTop !== before) update();
    };
    const finish = (commit: boolean) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("blur", cancel);
      window.removeEventListener("keydown", key, true);
      stop.current = null;
      remeasure.current = null;
      if (!current) return;
      cancelAnimationFrame(frame);
      document.body.style.cursor = cursor;
      document.body.style.userSelect = userSelect;
      // The release also clicks the row under the pointer; a drag must not open a session.
      const swallow = (click: MouseEvent) => {
        click.stopPropagation();
        click.preventDefault();
      };
      window.addEventListener("click", swallow, { capture: true, once: true });
      setTimeout(() => window.removeEventListener("click", swallow, true), 0);
      const { target, verb } = current;
      current = null;
      setDrag(null);
      if (commit && target && verb) live.current.onDrop(id, target);
    };
    const release = () => finish(true);
    const cancel = () => finish(false);
    const key = (pressedKey: KeyboardEvent) => {
      if (pressedKey.key !== "Escape" || !current) return;
      pressedKey.preventDefault();
      pressedKey.stopPropagation();
      finish(false);
    };
    const move = (next: PointerEvent) => {
      point.current = { x: next.clientX, y: next.clientY };
      if (!current) {
        if (Math.hypot(next.clientX - start.x, next.clientY - start.y) < DRAG_DISTANCE_PX) return;
        document.body.style.cursor = "grabbing";
        document.body.style.userSelect = "none";
        frame = requestAnimationFrame(scroll);
        remeasure.current = update;
      }
      placeGhost();
      update();
    };
    stop.current = cancel;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("blur", cancel);
    window.addEventListener("keydown", key, true);
  }, [placeGhost]);

  return { drag, ghostRef, onPointerDown };
}
