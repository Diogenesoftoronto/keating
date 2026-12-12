import type { SessionTreeNode } from "./session-tree";

/**
 * Per-device placement of sessions in the library: Pinned, Recent, or the
 * collapsed Earlier group. Pure: storage and "now" are always parameters.
 * Never synced; it does not touch `SessionMetadata`.
 */
export const SESSION_PLACEMENT_STORAGE_KEY = "keating:session-placement:v1";
/** A family with no activity for this long moves to Earlier on its own. */
export const EARLIER_AFTER_MS = 14 * 24 * 60 * 60 * 1000;
export const EARLIER_INITIAL_COUNT = 10;
export const EARLIER_PAGE_COUNT = 25;

export interface SessionPlacementState {
  version: 1;
  /** Root session id → when it was pinned (ISO). */
  pinned: Record<string, string>;
  /**
   * Pinned root ids in the learner's own order, top first. Pins made before
   * ordering existed are absent here and follow in the order they were pinned.
   */
  pinnedOrder: string[];
  /** Root session id → when the learner moved it to Earlier (ISO). */
  earlier: Record<string, string>;
  /** Root session id → when the learner moved it back to Recent (ISO). Blocks the 14-day rule. */
  kept: Record<string, string>;
  /** Whether the Earlier group is expanded. Defaults to closed. */
  earlierOpen: boolean;
}

export type SessionSection = "pinned" | "recent" | "earlier";

/** Where a dragged family lands. `index` counts the other pinned families above it. */
export type SessionDropTarget =
  | { section: "pinned"; index: number }
  | { section: "recent" }
  | { section: "earlier" };

export type SessionPlacementAction =
  /** Pin at the end, or at `index` among the other pins. Pinning a pinned family again only moves it. */
  | { type: "pin"; id: string; index?: number }
  | { type: "unpin"; id: string }
  | { type: "moveToEarlier"; id: string }
  | { type: "moveToRecent"; id: string }
  /** Take a family out of Pinned or Earlier. `keep` also exempts it from the 14-day rule. */
  | { type: "placeInRecent"; id: string; keep: boolean }
  | { type: "forget"; id: string }
  | { type: "setEarlierOpen"; open: boolean };

type StorageLike = Pick<Storage, "getItem" | "setItem">;

export function emptySessionPlacement(): SessionPlacementState {
  return { version: 1, pinned: {}, pinnedOrder: [], earlier: {}, kept: {}, earlierOpen: false };
}

/** Every pinned id, top first: the learner's order, then unordered pins by when they were pinned. */
export function pinnedSessionOrder(state: Pick<SessionPlacementState, "pinned" | "pinnedOrder">): string[] {
  const ordered = [...new Set(state.pinnedOrder)].filter((id) => id in state.pinned);
  const placed = new Set(ordered);
  const rest = Object.keys(state.pinned)
    .filter((id) => !placed.has(id))
    .sort((left, right) => state.pinned[left].localeCompare(state.pinned[right]) || left.localeCompare(right));
  return [...ordered, ...rest];
}

function stringRecord(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const record: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === "string" && !Number.isNaN(Date.parse(entry))) record[key] = entry;
  }
  return record;
}

export function readSessionPlacement(storage: StorageLike | undefined): SessionPlacementState {
  if (!storage) return emptySessionPlacement();
  try {
    const raw = storage.getItem(SESSION_PLACEMENT_STORAGE_KEY);
    if (!raw) return emptySessionPlacement();
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || (parsed as { version?: unknown }).version !== 1) {
      return emptySessionPlacement();
    }
    const value = parsed as Record<string, unknown>;
    const pinned = stringRecord(value.pinned);
    const order = Array.isArray(value.pinnedOrder) ? value.pinnedOrder.filter((id): id is string => typeof id === "string") : [];
    return {
      version: 1,
      pinned,
      // Storage written before ordering existed has no list; this fills it in.
      pinnedOrder: pinnedSessionOrder({ pinned, pinnedOrder: order }),
      earlier: stringRecord(value.earlier),
      kept: stringRecord(value.kept),
      earlierOpen: value.earlierOpen === true,
    };
  } catch {
    return emptySessionPlacement();
  }
}

export function writeSessionPlacement(storage: StorageLike | undefined, state: SessionPlacementState): void {
  if (!storage) return;
  try {
    storage.setItem(SESSION_PLACEMENT_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Placement is a convenience; storage failures leave the list usable.
  }
}

function without(record: Record<string, string>, id: string): Record<string, string> {
  if (!(id in record)) return record;
  const next = { ...record };
  delete next[id];
  return next;
}

function withoutPin(state: SessionPlacementState, id: string): Pick<SessionPlacementState, "pinned" | "pinnedOrder"> {
  if (!(id in state.pinned)) return { pinned: state.pinned, pinnedOrder: state.pinnedOrder };
  return { pinned: without(state.pinned, id), pinnedOrder: pinnedSessionOrder(state).filter((entry) => entry !== id) };
}

export function reduceSessionPlacement(
  state: SessionPlacementState,
  action: SessionPlacementAction,
  now: number,
): SessionPlacementState {
  const at = new Date(now).toISOString();
  switch (action.type) {
    case "pin": {
      const wasPinned = action.id in state.pinned;
      const current = pinnedSessionOrder(state);
      const others = current.filter((id) => id !== action.id);
      // A second pin without a position leaves the family where it is.
      const wanted = action.index ?? (wasPinned ? current.indexOf(action.id) : others.length);
      const index = Math.max(0, Math.min(others.length, Math.trunc(wanted)));
      if (wasPinned && current[index] === action.id) return state;
      return {
        ...state,
        pinned: wasPinned ? state.pinned : { ...state.pinned, [action.id]: at },
        pinnedOrder: [...others.slice(0, index), action.id, ...others.slice(index)],
        earlier: without(state.earlier, action.id),
      };
    }
    case "unpin":
      return { ...state, ...withoutPin(state, action.id) };
    case "moveToEarlier":
      return {
        ...state,
        ...withoutPin(state, action.id),
        earlier: { ...state.earlier, [action.id]: at },
        kept: without(state.kept, action.id),
      };
    case "moveToRecent":
      return { ...state, earlier: without(state.earlier, action.id), kept: { ...state.kept, [action.id]: at } };
    case "placeInRecent":
      return {
        ...state,
        ...withoutPin(state, action.id),
        earlier: without(state.earlier, action.id),
        kept: action.keep ? { ...state.kept, [action.id]: at } : state.kept,
      };
    case "forget":
      return {
        ...state,
        ...withoutPin(state, action.id),
        earlier: without(state.earlier, action.id),
        kept: without(state.kept, action.id),
      };
    case "setEarlierOpen":
      return state.earlierOpen === action.open ? state : { ...state, earlierOpen: action.open };
  }
}

/** Latest `lastModified` anywhere in a fork family, as epoch ms. */
export function familyActivity(root: SessionTreeNode): number {
  let latest = Date.parse(root.session.lastModified) || 0;
  for (const child of root.children) latest = Math.max(latest, familyActivity(child));
  return latest;
}

function familyContains(root: SessionTreeNode, id: string | undefined): boolean {
  if (!id) return false;
  if (root.session.id === id) return true;
  return root.children.some((child) => familyContains(child, id));
}

/** Where a fork family belongs. Placement always follows the family's root. */
export function sessionSection(
  root: SessionTreeNode,
  state: SessionPlacementState,
  now: number,
  activeSessionId?: string,
): SessionSection {
  const id = root.session.id;
  if (state.pinned[id]) return "pinned";
  const activity = familyActivity(root);
  const movedAt = state.earlier[id];
  // A family the learner moved returns to Recent once anyone in it is used again.
  if (movedAt) return activity > Date.parse(movedAt) ? "recent" : "earlier";
  if (state.kept[id] || familyContains(root, activeSessionId)) return "recent";
  return now - activity >= EARLIER_AFTER_MS ? "earlier" : "recent";
}

export interface SessionSections {
  pinned: SessionTreeNode[];
  recent: SessionTreeNode[];
  earlier: SessionTreeNode[];
}

/**
 * Split recency-sorted fork-tree roots into sections without splitting a family.
 * Recent and Earlier keep recency order; Pinned follows the learner's own order.
 */
export function buildSessionSections(
  roots: SessionTreeNode[],
  state: SessionPlacementState,
  now: number,
  activeSessionId?: string,
): SessionSections {
  const sections: SessionSections = { pinned: [], recent: [], earlier: [] };
  for (const root of roots) sections[sessionSection(root, state, now, activeSessionId)].push(root);
  if (sections.pinned.length > 1) {
    const position = new Map(pinnedSessionOrder(state).map((id, index) => [id, index]));
    sections.pinned.sort((left, right) => (position.get(left.session.id) ?? 0) - (position.get(right.session.id) ?? 0));
  }
  return sections;
}

/** What a drop would do to a family that sits in `from`, in words the row can show. Null changes nothing. */
export type SessionDropVerb = "pin" | "reorder" | "unpin" | "toRecent" | "toEarlier";

/** `position` is where the family already sits in Pinned, when it does. */
export function sessionDropVerb(from: SessionSection, target: SessionDropTarget, position?: number): SessionDropVerb | null {
  if (target.section === "pinned") {
    if (from !== "pinned") return "pin";
    return position === undefined || position === target.index ? null : "reorder";
  }
  if (target.section === from) return null;
  if (target.section === "earlier") return "toEarlier";
  return from === "pinned" ? "unpin" : "toRecent";
}

export interface DropZoneBox {
  section: SessionSection;
  top: number;
  bottom: number;
}

export interface PinnedFamilyBox {
  id: string;
  top: number;
  bottom: number;
}

/**
 * The drop a pointer at `y` means. `zones` are the sections on screen and
 * `pinned` the pinned families, both top to bottom in one coordinate space.
 * A pointer between or beyond zones takes the nearest one, so a drop is never lost.
 */
export function resolveSessionDropTarget(
  y: number,
  zones: readonly DropZoneBox[],
  pinned: readonly PinnedFamilyBox[],
  draggedId: string,
): SessionDropTarget | null {
  let nearest: DropZoneBox | undefined;
  let distance = Infinity;
  for (const zone of zones) {
    const gap = y < zone.top ? zone.top - y : y > zone.bottom ? y - zone.bottom : 0;
    if (gap < distance) {
      nearest = zone;
      distance = gap;
    }
  }
  if (!nearest) return null;
  if (nearest.section !== "pinned") return { section: nearest.section };
  const others = pinned.filter((family) => family.id !== draggedId);
  return { section: "pinned", index: others.filter((family) => y > (family.top + family.bottom) / 2).length };
}

export interface EarlierPage {
  /** Families to render under the Earlier header. */
  roots: SessionTreeNode[];
  /** How many more a "Show more" click would add (0 hides the button). */
  nextCount: number;
  /** Families not rendered yet. */
  remaining: number;
}

/**
 * What the Earlier group shows. Closed, it still shows the family holding
 * the open session so the current session never disappears.
 */
export function pageEarlierSessions(
  earlier: SessionTreeNode[],
  { open, limit, activeSessionId }: { open: boolean; limit: number; activeSessionId?: string },
): EarlierPage {
  const activeRoot = earlier.find((root) => familyContains(root, activeSessionId));
  if (!open) return { roots: activeRoot ? [activeRoot] : [], nextCount: 0, remaining: earlier.length };
  const shown = earlier.slice(0, Math.max(0, limit));
  if (activeRoot && !shown.includes(activeRoot)) shown.push(activeRoot);
  const remaining = earlier.length - shown.length;
  return { roots: shown, nextCount: Math.min(EARLIER_PAGE_COUNT, remaining), remaining };
}
