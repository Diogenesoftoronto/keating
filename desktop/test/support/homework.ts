/**
 * What a task shows of the rounds before its own. The sources of the web app are
 * given as data; everything else is its own code.
 */
import { loadEarlierRounds } from "../../../web/src/keating/homework/load-assignments";
import { presentationsFromAssistantText } from "../../../web/src/keating/judgement/active-work-host";
import { transcriptMessageText } from "../../../web/src/keating/openui/transcript-documents";
import type { OpenUiPresentationRecord } from "../../../web/src/keating/storage";

export interface Evening {
  session: string;
  messages: { role: string; content: unknown; timestamp?: number }[];
  /** The page's local storage. */
  texts: Record<string, string>;
  /** The list `tasks` of `keating-submissions`. */
  tasks: Record<string, unknown>;
  /** What was shown before the tutor wrote a reply anew. */
  shown: OpenUiPresentationRecord[];
}

export async function earlierRounds(evening: Evening, documentId: string, nodeId: string, round: number): Promise<unknown> {
  const records = evening.messages.flatMap((message, index) => message.role !== "assistant" ? [] : presentationsFromAssistantText(
    transcriptMessageText(message.content),
    { sessionId: evening.session, messageId: `assistant-${index}-${message.timestamp ?? ""}` },
    null,
    message.timestamp,
  ));
  const all = [...evening.shown, ...records];
  const entry = await loadEarlierRounds(documentId, nodeId, {
    getOpenUiPresentations: async (session) => all.filter((record) => session === undefined || record.sessionId === session),
    loadSession: async (id) => (id === evening.session ? { messages: evening.messages } : null),
    readLocal: async <T>(_store: string, key: string) => evening.tasks[key] as T | undefined,
    storage: { getItem: (name) => evening.texts[name] ?? null },
  });
  // The card leaves out the others: see `EarlierRounds.tsx`.
  const earlier = entry?.earlierRounds.filter((other) => other.round < round && other.documentId !== documentId) ?? [];
  return earlier.map(({ round: number, submission, feedback }) => ({ round: number, submission, feedback }));
}
