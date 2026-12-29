import { SessionManager, type SessionInfo } from "@earendil-works/pi-coding-agent";
import { realpathSync } from "node:fs";

import { sessionsDir } from "../core/paths.js";
import type { SacredMenuRow } from "./sacred-menu.js";
import { sacredSanitizeText, sacredTextWidth, sacredTruncateText } from "./sacred.js";

export type TuiSessionInfo = Pick<
  SessionInfo,
  "path" | "id" | "name" | "parentSessionPath" | "created" | "modified" | "messageCount" | "firstMessage"
>;

export interface TuiSessionItem extends TuiSessionInfo {
  active: boolean;
  title: string;
}

export interface TuiSessionTreeRow {
  item: TuiSessionItem;
  depth: number;
  isLast: boolean;
  ancestorContinues: readonly boolean[];
  hasChildren: boolean;
}

interface TuiSessionTreeNode {
  item: TuiSessionItem;
  path: string;
  parentPath?: string;
  children: TuiSessionTreeNode[];
  latestActivity: number;
}

/** List the same project-scoped session directory used by Keating's Pi RPC. */
export function listProjectTuiSessions(cwd: string): Promise<TuiSessionInfo[]> {
  return SessionManager.list(cwd, sessionsDir(cwd));
}

function compactText(value: string, maxWidth: number): string {
  return sacredTruncateText(sacredSanitizeText(value), maxWidth);
}

/** Lists cut a title to the room they have; this only keeps a pasted page from being one. */
const MAX_TITLE = 80;

function sessionTitle(session: TuiSessionInfo): string {
  return compactText(session.name || session.firstMessage || session.id, MAX_TITLE) || "Untitled session";
}

export function tuiSessionItems(sessions: readonly TuiSessionInfo[], activePath?: string): TuiSessionItem[] {
  const canonicalActivePath = canonicalSessionPath(activePath);
  return [...sessions]
    .sort((left, right) => right.modified.getTime() - left.modified.getTime())
    .map((session) => ({
      ...session,
      active: canonicalSessionPath(session.path) === canonicalActivePath,
      title: sessionTitle(session),
    }));
}

function canonicalSessionPath(path: string | undefined): string | undefined {
  if (!path) return undefined;
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

function sessionTreeNodes(
  sessions: readonly TuiSessionInfo[],
  activePath?: string,
): TuiSessionTreeNode[] {
  const items = tuiSessionItems(sessions, activePath);
  const byPath = new Map<string, TuiSessionTreeNode>();
  for (const item of items) {
    const path = canonicalSessionPath(item.path) ?? item.path;
    byPath.set(path, {
      item,
      path,
      parentPath: canonicalSessionPath(item.parentSessionPath),
      children: [],
      latestActivity: item.modified.getTime(),
    });
  }

  const wouldCreateCycle = (node: TuiSessionTreeNode, parent: TuiSessionTreeNode): boolean => {
    const seen = new Set<string>([node.path]);
    let cursor: TuiSessionTreeNode | undefined = parent;
    while (cursor) {
      if (seen.has(cursor.path)) return true;
      seen.add(cursor.path);
      cursor = cursor.parentPath ? byPath.get(cursor.parentPath) : undefined;
    }
    return false;
  };

  const roots: TuiSessionTreeNode[] = [];
  for (const node of byPath.values()) {
    const parent = node.parentPath ? byPath.get(node.parentPath) : undefined;
    if (parent && parent !== node && !wouldCreateCycle(node, parent)) parent.children.push(node);
    else roots.push(node);
  }

  const updateLatestActivity = (node: TuiSessionTreeNode): number => {
    for (const child of node.children) {
      node.latestActivity = Math.max(node.latestActivity, updateLatestActivity(child));
    }
    return node.latestActivity;
  };
  const sortBySubtreeActivity = (nodes: TuiSessionTreeNode[]): void => {
    nodes.sort((left, right) => right.latestActivity - left.latestActivity);
    for (const node of nodes) sortBySubtreeActivity(node.children);
  };
  for (const root of roots) updateLatestActivity(root);
  sortBySubtreeActivity(roots);
  return roots;
}

/**
 * Build the cross-session fork forest used by the Sacred-style TreeView.
 * Paths remain opaque values; only the returned display helpers expose titles.
 */
export function tuiSessionTreeRows(
  sessions: readonly TuiSessionInfo[],
  activePath?: string,
): TuiSessionTreeRow[] {
  const rows: TuiSessionTreeRow[] = [];
  const walk = (
    node: TuiSessionTreeNode,
    depth: number,
    ancestorContinues: readonly boolean[],
    isLast: boolean,
  ): void => {
    rows.push({ item: node.item, depth, isLast, ancestorContinues, hasChildren: node.children.length > 0 });
    for (const [index, child] of node.children.entries()) {
      const childIsLast = index === node.children.length - 1;
      walk(child, depth + 1, [...ancestorContinues, depth > 0 ? !isLast : false], childIsLast);
    }
  };
  const roots = sessionTreeNodes(sessions, activePath);
  for (const [index, root] of roots.entries()) walk(root, 0, [], index === roots.length - 1);
  return rows;
}

/** How long ago, in as few characters as say it. */
export function relativeAge(modified: Date, now: Date): string {
  const elapsedMinutes = Math.max(0, Math.floor((now.getTime() - modified.getTime()) / 60_000));
  if (elapsedMinutes < 1) return "now";
  if (elapsedMinutes < 60) return `${elapsedMinutes}m`;
  const hours = Math.floor(elapsedMinutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d`;
  return modified.toISOString().slice(0, 10);
}

/**
 * Two columns per level. Roots carry no connector at all, so a flat list of
 * sessions reads as a plain list and only real forks draw lineage.
 */
function treeBranches(row: TuiSessionTreeRow): string {
  if (row.depth === 0) return "";
  const ancestors = row.ancestorContinues.slice(1).map((continues) => (continues ? "│ " : "  ")).join("");
  return `${ancestors}${row.isLast ? "└ " : "├ "}`;
}

/** A session in the fork forest. The title owns the width; its age is the only metadata. */
export function sessionTreeRow(row: TuiSessionTreeRow, now = new Date()): SacredMenuRow {
  return { lead: treeBranches(row), label: row.item.title, hint: relativeAge(row.item.modified, now), current: row.item.active };
}

/** A session in the picker, where there is room to say how long it is and where it came from. */
export function sessionRow(item: TuiSessionItem, now = new Date()): SacredMenuRow {
  const count = `${item.messageCount} message${item.messageCount === 1 ? "" : "s"}`;
  return {
    label: item.title,
    detail: item.parentSessionPath ? `${count} · fork` : count,
    hint: relativeAge(item.modified, now),
    current: item.active,
  };
}

export function sessionOption(item: TuiSessionItem, index: number, now = new Date()): string {
  const active = item.active ? "ACTIVE" : "saved";
  const lineage = item.parentSessionPath ? " · fork" : "";
  const count = `${item.messageCount} message${item.messageCount === 1 ? "" : "s"}`;
  return `${index + 1}. ${item.title} · ${active}${lineage} · ${count} · ${relativeAge(item.modified, now)}`;
}

export const SESSION_ACTIONS = [
  "Resume session",
  "Resume and rename",
  "Fork whole current branch",
  "Fork from an earlier turn",
] as const;

/** What each action does, beside it in the list. */
export const SESSION_ACTION_MEANS: ReadonlyMap<string, string> = new Map(Object.entries({
  "Resume session": "carry on where it stopped",
  "Resume and rename": "and give it a name",
  "Fork whole current branch": "a copy; this one stays as it is",
  "Fork from an earlier turn": "go back to a question of yours",
} satisfies Record<(typeof SESSION_ACTIONS)[number], string>));

export function forkMessageOption(message: { entryId: string; text: string }, index: number): string {
  const prefix = `${index + 1}. `;
  const available = Math.max(0, 72 - sacredTextWidth(prefix));
  const text = compactText(message.text, available) || compactText(`Turn ${index + 1}`, available);
  return sacredTruncateText(`${prefix}${text}`, 72);
}
