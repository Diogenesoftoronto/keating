/**
 * What the list beside a chat shows of one lesson. The sources of the web app are given as data; everything else is
 * its own code.
 */
import type { OpenUiPresentationRecord } from "../../../web/src/keating/storage";
import { withoutPresentationTwins } from "../../../web/src/keating/openui/presentation-twins";
import { loadSessionMaterials, type SessionMaterial } from "../../../web/src/keating/session-materials";
import type { Evening } from "./homework";

export interface Lesson extends Evening {
  /** Records of their own, by the names of their stores. */
  saved: Record<string, any[]>;
}

/** What there is to see: the part as it is now with the number of its deeds, or the record. */
function content(material: SessionMaterial): object {
  if (material.source === "missing") return {};
  if (material.source === "saved") return { saved: [material.legacyType, material.data] };
  if (material.source === "openui") {
    return { document: material.documentId, node: material.document.nodes[0], deeds: material.receipts.filter(({ action }) => "nodeId" in action).length };
  }
  const { workspace } = material;
  const nodes = workspace.kind === "plan" ? workspace.current.nodes.filter(({ type }) => type === "study-plan") : workspace.document.nodes;
  return { document: material.documentId, node: nodes[0] };
}

/** What came at the same time stands in this order. */
export const inOrder = (names: string[]): string[] => names.toSorted((left, right) => left.localeCompare(right));

export async function materials(lesson: Lesson, now: number): Promise<unknown> {
  // The database gives its records in the order of their names.
  const shown = withoutPresentationTwins(lesson.shown.toSorted((left, right) => (left.id < right.id ? -1 : 1)));
  const found = await loadSessionMaterials({
    getOpenUiPresentations: async (session): Promise<OpenUiPresentationRecord[]> => shown.filter((record) => record.sessionId === session),
    loadSession: async () => ({ messages: lesson.messages }),
    readLocal: async <T>(_store: string, key: string) => lesson.tasks[key] as T | undefined,
    getLegacyRecords: async () => ({
      plans: lesson.saved["lesson-plans"], maps: lesson.saved["lesson-maps"], animations: lesson.saved.animations,
      decks: lesson.saved.decks, verifications: lesson.saved.verifications,
    }),
  }, lesson.session, { getItem: (name) => lesson.texts[name] ?? null }, { now });
  return found.materials.map((material) => ({
    key: material.key, group: material.group, label: material.label, title: material.title, at: material.presentedAt,
    status: material.status, ...content(material),
  }));
}
