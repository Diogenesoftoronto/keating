import { createHash, randomUUID } from "node:crypto";
import { toolResultCard } from "../core/cards.js";
import type { KeatingPiModel } from "../runtime/pty-rpc-client.js";
import { actionCelebration, gradedQuizCelebration, type Celebration } from "./celebration.js";
import {
  messageText,
  NO_MODEL,
  sanitizeDiagnostic,
  transcriptEntriesFromMessages,
  type TranscriptEntry,
  type TuiHeaderState,
} from "./view-model.js";
import {
  UI_CONTRACT_VERSION,
  applyReview,
  initialSrsState,
  objectiveCredit,
  validateUiActionCorrelation,
  type SrsRating,
  type UiAction,
  type UiActionDispatcher,
  type UiActionResult,
  type UiDeckRating,
  type UiDocument,
  type UiDocumentNode,
  type UiOption,
  type UiQuestion,
  type UiRowAnswer,
  type UiQuestionGroupResponse,
  type UiQuizResponse,
  type UiStudyPlanItem,
} from "./learner-contracts.js";
import { adaptToolResultToUiDocument, adaptUiDocument } from "./ui/adapter.js";
import { answerForQuizResponse } from "./ui/answers.js";
import { PI_UI_ACTION_RESULT_PREFIX } from "./ui/rpc-action-transport.js";
import { uiDocumentPresentation } from "./ui/render.js";
import { carriesUiDocument, documentsFromMessage, splitAssistantOpenUiDocuments, TUI_SUBMISSION_MESSAGE } from "./ui/assistant-documents.js";
export { splitAssistantOpenUiDocuments } from "./ui/assistant-documents.js";
import {
  hasMeaningfulToolResult,
  MISSING_TOOL_RESULT_MESSAGE,
} from "./tool-result.js";

/**
 * Renderer-free controller for RPC hosts. Translates pi RPC events into
 * calls on a HostSurface, and services extension UI requests (select,
 * confirm, input, editor) by presenting them through the surface and
 * sending extension_ui_response commands back. The OpenTUI host implements
 * HostSurface with real widgets; tests implement it with scripted answers.
 */

export interface HostSurface {
  /** Replace the transcript with hydrated session history. */
  hydrateEntries(entries: TranscriptEntry[]): void;
  /** Append a completed, semantically typed transcript entry. */
  appendEntry(entry: TranscriptEntry): void;
  /** Replace the in-progress streaming assistant entry (null clears it). */
  setStreaming(entry: TranscriptEntry | null): void;
  setStatus(text: string): void;
  setHeaderState(state: Partial<TuiHeaderState>): void;
  setEditorText(text: string): void;
  setWidget(key: string, lines: string[] | undefined, placement?: string): void;
  setTitle(title: string): void;
  /** Present the active canonical document and its keyboard-addressable controls. */
  setUiDocument(document: UiDocument | null, controls: readonly UiDocumentControl[]): void;
  /** The learner has got something done. The transcript says so too, so a host may leave this out. */
  celebrate?(earned: Celebration): void;
  /** Resolve with the chosen option string, or undefined when cancelled. `message` is there to be read before choosing. */
  presentSelect(title: string, options: string[], message?: string): Promise<string | undefined>;
  /** Resolve with every option the learner has marked, at least one and in the order given, or undefined when cancelled. */
  presentChoices(title: string, options: string[]): Promise<string[] | undefined>;
  /** Show a card: its front, which is in the title, and once the learner asks for it the back. Resolve with how well it came to mind, or undefined when they stop. */
  presentCard(title: string, back: string): Promise<{ rating: SrsRating; at: string } | undefined>;
  /** Resolve with the decision, or undefined when cancelled. */
  presentConfirm(title: string, message: string): Promise<boolean | undefined>;
  presentInput(title: string, placeholder?: string): Promise<string | undefined>;
  /** `message` says what to keep to while writing. */
  presentEditor(title: string, prefill?: string, message?: string): Promise<string | undefined>;
}

/** A deliberately small, renderer-independent terminal control. */
export interface UiDocumentControl {
  id: string;
  label: string;
  description?: string;
  /** There for whoever looks for it. The learner is neither waited for nor pointed to it. */
  aside?: boolean;
  /** Cancelling never dispatches; failures retain the entered action for retry. */
  run(): Promise<void>;
}

/** Optional evidence collection never owns answer delivery. */
export interface TuiQuizPerformanceController {
  estimate(): Promise<{ ok: true; expectedCorrect: number; itemCount: number } | { ok: false; reason: string }>;
  touch(): void;
  hint(questionId: string): void;
  prepareSubmission(action: UiAction): Promise<unknown> | unknown;
  collectCommitted(action: UiAction, document: UiDocument): Promise<unknown>;
  dispose(): void;
}

/** A quiz or a group of questions being worked through: the answers so far, and the time they took. */
interface Sitting {
  readonly responses: UiQuestionGroupResponse[];
  readonly perQuestionMs: Record<string, number>;
  totalMs: number;
}

type QuestionsNode = Extract<UiDocumentNode, { type: "quiz" | "question-group" }>;
type DeckNode = Extract<UiDocumentNode, { type: "deck" }>;

interface TuiQuizAttempt {
  controller?: TuiQuizPerformanceController;
  touched: boolean;
  estimated: boolean;
  busy: boolean;
}

export interface HostControllerOptions {
  createQuizPerformance?: (document: UiDocument, nodeId: string, isCurrent: () => boolean) => TuiQuizPerformanceController;
  exportQuizPerformanceEvidence?: (documentId: string) => Promise<{ path: string }>;

  /**
   * Persistence, exact-once receipts, and transport remain outside the TUI.
   * The injected dispatcher can be a UiActionJournalStore-backed adapter.
   */
  uiActionDispatcher?: UiActionDispatcher;
  restoreUiDocument?: (document: UiDocument) => Promise<UiDocument>;
  /** How the words of a question or a card are printed, which the tutor writes in Markdown. */
  words?: (text: string) => string;
}

export interface HostClientLike {
  onEvent(listener: (event: unknown) => void): (() => void) | void;
  getMessages?(): Promise<unknown[]>;
  respondToExtensionUI?(response: { type: "extension_ui_response"; id: string; value?: string; confirmed?: boolean; cancelled?: true; reason?: string }): Promise<void>;
  getState?(): Promise<unknown>;
  cycleModel?(): Promise<{ model: { provider?: string; id?: string }; thinkingLevel?: string } | null>;
  getAvailableModels?(): Promise<KeatingPiModel[]>;
  setModel?(provider: string, modelId: string): Promise<{ provider?: string; id?: string }>;
  cycleThinkingLevel?(): Promise<{ level: string } | null>;
  /** Execute an explicit user-entered ! command through Pi's shell runner. */
  bash?(command: string): Promise<unknown>;
  newSession?(): Promise<{ cancelled: boolean }>;
  switchSession?(sessionPath: string): Promise<{ cancelled: boolean }>;
  setSessionName?(name: string): Promise<void>;
  clone?(): Promise<{ cancelled: boolean }>;
  getForkMessages?(): Promise<Array<{ entryId: string; text: string }>>;
  fork?(entryId: string): Promise<{ text: string; cancelled: boolean }>;
  abort?(): Promise<void>;
}

/** The part of Pi's session state the header shows. */
interface PiSessionState {
  model?: { provider?: string; id?: string };
  thinkingLevel?: string;
  sessionName?: string;
  sessionId?: string;
  sessionFile?: string;
  isStreaming?: boolean;
}

interface UiRequestEvent {
  type: "extension_ui_request";
  id?: string;
  method?: string;
  title?: string;
  options?: string[];
  message?: string;
  placeholder?: string;
  prefill?: string;
  statusText?: string;
  text?: string;
  widgetKey?: string;
  widgetLines?: string[];
  widgetPlacement?: string;
  document?: unknown;
  notifyType?: "info" | "warning" | "error";
}

function briefArgs(args: unknown): string {
  if (!args || typeof args !== "object") return "";
  const entries = Object.entries(args as Record<string, unknown>)
    .filter(([, value]) => typeof value === "string" || typeof value === "number" || typeof value === "boolean")
    .slice(0, 3)
    .map(([key, value]) => {
      const text = /(?:key|token|secret|password)/i.test(key) ? "[redacted]" : sanitizeDiagnostic(String(value), 80);
      return `${key}=${text.length > 40 ? `${text.slice(0, 40)}…` : text}`;
    });
  return entries.join(", ");
}

/** The quiz tool asks through Pi's own dialogs, with the level of each question before it. */
const QUIZ_QUESTION = /^\[(recall|comprehension|application|analysis|transfer)\] ([^]+)$/;

/** A question, a quiz or a deck as it is printed. Ids and answers stay as they are, since they go back to the tutor. */
function worded(node: UiDocumentNode, words: (text: string) => string): UiDocumentNode {
  const question = <Question extends UiQuestion>(asked: Question): Question => ({
    ...asked,
    prompt: words(asked.prompt),
    ...(asked.hint ? { hint: words(asked.hint) } : {}),
    ...(asked.choices ? { choices: asked.choices.map((choice) => ({ ...choice, label: words(choice.label) })) } : {}),
  });
  switch (node.type) {
    case "question": return question(node);
    case "question-group": return { ...node, questions: node.questions.map(question) };
    case "quiz": return { ...node, questions: node.questions.map(question) };
    case "deck": return { ...node, cards: node.cards.map((card) => ({ ...card, front: words(card.front), back: words(card.back) })) };
    default: return node;
  }
}

/** What the dialog of one question among several says: how far along it is, then the question. */
function numbered(questions: readonly UiQuestion[], question: UiQuestion): string {
  return `${questions.length > 1 ? `Question ${questions.indexOf(question) + 1} of ${questions.length}` : "Your answer"}\n${question.prompt}`;
}

/** Choices as they are listed: with their ids where these are keys, such as "b", and never with one that is only a name for the machine. */
function choiceOptions(choices: readonly UiOption[]): string[] {
  const shared = (label: string) => choices.filter((choice) => choice.label === label).length > 1;
  return choices.map(({ id, label }) => (id.length <= 2 || shared(label) ? `${id} · ${label}` : label));
}

export class HostController {
  private client: HostClientLike;
  private surface: HostSurface;
  /** Serializes UI requests: pi awaits each dialog, but never assume only one is outstanding. */
  private uiQueue: Promise<void> = Promise.resolve();
  private entrySequence = 0;
  private actionSequence = 0;
  private readonly actionNonce = randomUUID();
  private quizSource: string | undefined;
  private readonly quizAttempts = new Map<string, TuiQuizAttempt>();
  /** What the learner turned away from halfway, by the node it belongs to. */
  private readonly sittings = new Map<string, Sitting>();
  /** The cards already rated of a deck being gone through, by node. */
  private readonly rounds = new Map<string, UiDeckRating[]>();
  private readonly exposedQuizSources = new Set<string>();
  private readonly knownQuizDocuments = new Set<string>();
  private readonly quizOptions: Pick<HostControllerOptions, "createQuizPerformance" | "exportQuizPerformanceEvidence">;
  private activeDocument: UiDocument | null = null;
  private lastUndeliveredAction: UiAction | null = null;
  private currentSessionPath: string | undefined;
  private readonly uiActionDispatcher?: UiActionDispatcher;
  private readonly restoreUiDocument?: (document: UiDocument) => Promise<UiDocument>;
  private readonly words: (text: string) => string;

  constructor(client: HostClientLike, surface: HostSurface, options: HostControllerOptions = {}) {
    this.client = client;
    this.surface = surface;
    this.uiActionDispatcher = options.uiActionDispatcher;
    this.restoreUiDocument = options.restoreUiDocument;
    this.words = options.words ?? ((text) => text);
    this.quizOptions = options;
  }

  /** Allows a host to expose the currently focused canonical document. */
  getActiveUiDocument(): UiDocument | null {
    return this.activeDocument;
  }

  getCurrentSessionPath(): string | undefined {
    return this.currentSessionPath;
  }

  /** Listen to the tutor. The returned function stops that: the tutor may still be talking when the learner leaves. */
  attach(): () => void {
    const detach = this.client.onEvent((event) => this.handleEvent(event)) ?? undefined;
    return () => detach?.();
  }

  async initialize(): Promise<void> {
    await this.reloadSession(false);
  }

  private async reloadSession(clearDocument: boolean): Promise<void> {
    const [messages, state] = await Promise.allSettled([
      this.client.getMessages?.() ?? Promise.resolve([]),
      this.readSessionState(),
    ]);
    this.surface.setStreaming(null);
    if (clearDocument) this.clearActiveDocument();
    if (messages.status === "fulfilled") {
      this.surface.hydrateEntries(transcriptEntriesFromMessages(messages.value));
      const latest = messages.value.flatMap(documentsFromMessage).at(-1);
      if (latest) {
        this.rememberQuizDocument(latest);
        try {
          const restored = await this.restoreUiDocument?.(latest) ?? latest;
          const adapted = adaptUiDocument(restored);
          if (!adapted.ok) throw new Error("The saved learning document is invalid.");
          this.activeDocument = adapted.document;
          this.reconcileQuizAttempts(adapted.document);
          // Prior answer/hint exposure is unknown when restoring a session.
          for (const node of adapted.document.nodes) if (node.type === "quiz") {
            const attempt = this.quizAttempt(adapted.document, node.id);
            this.touchQuiz(attempt);
          }
          this.surface.setUiDocument(adapted.document, this.documentControls(adapted.document));
          if (restored.revision > latest.revision) {
            const presentation = uiDocumentPresentation(restored);
            this.append("artifact", presentation.heading, presentation.body.join("\n"));
          }
        } catch (error) {
          this.clearActiveDocument();
          this.appendError("Saved document unavailable", error);
        }
      }
    } else {
      this.appendError("Session history unavailable", messages.reason);
    }
    if (state.status === "fulfilled") this.applySessionState(state.value);
    else this.appendError("Session state unavailable", state.reason);
  }

  private clearActiveDocument(): void {
    this.dispose();
    this.activeDocument = null;
    this.lastUndeliveredAction = null;
    this.surface.setUiDocument(null, []);
  }

  private nextId(prefix: string): string {
    this.entrySequence += 1;
    return `${prefix}-${Date.now()}-${this.entrySequence}`;
  }

  private append(kind: TranscriptEntry["kind"], title: string, body: string, detail?: string): void {
    this.surface.appendEntry({ id: this.nextId(kind), kind, title, body, detail });
  }

  private appendError(title: string, error: unknown): void {
    this.append("error", title, sanitizeDiagnostic(error) || "No diagnostic was provided.");
  }

  private celebrate(earned: Celebration | null): void {
    if (earned) this.surface.celebrate?.(earned);
  }

  /**
   * What Pi says about the session. It names the model it was started with even
   * when no provider is connected for it; such a model cannot answer, and is
   * left out.
   */
  private async readSessionState(): Promise<PiSessionState | undefined> {
    const [reported, models] = await Promise.all([
      this.client.getState?.(),
      this.client.getAvailableModels?.().catch(() => undefined),
    ]);
    const state = reported as PiSessionState | undefined;
    if (!state || !models || models.some(({ provider }) => provider === state.model?.provider)) return state;
    return { ...state, model: undefined };
  }

  private applySessionState(state: PiSessionState | undefined): void {
    if (!state) return;
    const provider = state.model?.provider;
    const modelId = state.model?.id;
    const model = [provider, modelId].filter(Boolean).join("/") || NO_MODEL;
    const sessionFileName = state.sessionFile?.split(/[\\/]/).at(-1)?.replace(/\.jsonl$/, "");
    this.currentSessionPath = state.sessionFile;
    this.surface.setHeaderState({
      model,
      thinking: state.thinkingLevel || "off",
      session: state.sessionName || sessionFileName || state.sessionId || "new session",
      busy: Boolean(state.isStreaming),
    });
  }

  async cycleModel(): Promise<void> {
    if (!this.client.cycleModel) return this.appendError("Model change unavailable", "This Pi runtime does not support model cycling.");
    try {
      const result = await this.client.cycleModel();
      if (!result) {
        this.append("notice", "Model unchanged", "No other configured model is available.");
        return;
      }
      const model = [result.model.provider, result.model.id].filter(Boolean).join("/");
      this.surface.setHeaderState({ model, ...(result.thinkingLevel ? { thinking: result.thinkingLevel } : {}) });
      this.append("notice", "Model changed", model);
    } catch (error) {
      this.appendError("Could not change model", error);
    }
  }

  async setModel(provider: string, modelId: string): Promise<void> {
    if (!this.client.setModel) return this.appendError("Model selection unavailable", "This Pi runtime does not support selecting a model.");
    try {
      const result = await this.client.setModel(provider, modelId);
      const model = [result.provider || provider, result.id || modelId].filter(Boolean).join("/");
      this.surface.setHeaderState({ model });
      this.append("notice", "Model changed", model);
    } catch (error) {
      this.appendError("Could not select model", error);
    }
  }

  async cycleThinking(): Promise<void> {
    if (!this.client.cycleThinkingLevel) return this.appendError("Thinking change unavailable", "This Pi runtime does not support thinking controls.");
    try {
      const result = await this.client.cycleThinkingLevel();
      if (!result) {
        this.append("notice", "Thinking unchanged", "The current model does not expose another thinking level.");
        return;
      }
      this.surface.setHeaderState({ thinking: result.level });
      this.append("notice", "Thinking changed", result.level);
    } catch (error) {
      this.appendError("Could not change thinking", error);
    }
  }

  async newSession(): Promise<void> {
    if (!this.client.newSession) return this.appendError("New session unavailable", "This Pi runtime does not support session reset.");
    try {
      const result = await this.client.newSession();
      if (result.cancelled) {
        this.append("notice", "New session cancelled", "The current session is still active.");
        return;
      }
      this.surface.setStreaming(null);
      this.surface.hydrateEntries([]);
      this.clearActiveDocument();
      this.surface.setHeaderState({ session: "new session", busy: false });
      this.append("notice", "Fresh session", "Ready for a new learning goal.");
      this.applySessionState(await this.readSessionState());
    } catch (error) {
      this.appendError("Could not start a new session", error);
    }
  }

  async resumeSession(sessionPath: string): Promise<boolean> {
    if (!this.client.switchSession) {
      this.appendError("Session resume unavailable", "This Pi runtime does not support switching sessions.");
      return false;
    }
    try {
      if (sessionPath !== this.currentSessionPath) {
        const result = await this.client.switchSession(sessionPath);
        if (result.cancelled) {
          this.append("notice", "Session switch cancelled", "The current session is still active.");
          return false;
        }
      }
      await this.reloadSession(true);
      this.append("notice", "Session resumed", "Everything is as you left it.");
      return true;
    } catch (error) {
      this.appendError("Could not resume session", error);
      return false;
    }
  }

  async renameCurrentSession(name: string): Promise<boolean> {
    const nextName = name.trim();
    if (!nextName) {
      this.append("error", "Session name unchanged", "Enter a non-empty name. The current session remains active.");
      return false;
    }
    if (!this.client.setSessionName) {
      this.appendError("Session rename unavailable", "This Pi runtime does not support session names.");
      return false;
    }
    try {
      await this.client.setSessionName(nextName);
      this.applySessionState(await this.readSessionState());
      this.append("notice", "Session renamed", nextName);
      return true;
    } catch (error) {
      this.appendError("Could not rename session", error);
      return false;
    }
  }

  async cloneCurrentSession(): Promise<boolean> {
    if (!this.client.clone) {
      this.appendError("Session fork unavailable", "This Pi runtime does not support cloning the active branch.");
      return false;
    }
    try {
      const result = await this.client.clone();
      if (result.cancelled) {
        this.append("notice", "Session fork cancelled", "The original session remains active.");
        return false;
      }
      await this.reloadSession(true);
      this.append("notice", "Session forked", "This is the copy; the original stays saved.");
      return true;
    } catch (error) {
      this.appendError("Could not fork session", error);
      return false;
    }
  }

  async forkMessages(): Promise<Array<{ entryId: string; text: string }>> {
    if (!this.client.getForkMessages) {
      this.appendError("Turn fork unavailable", "This Pi runtime cannot enumerate forkable turns.");
      return [];
    }
    try {
      return await this.client.getForkMessages();
    } catch (error) {
      this.appendError("Could not load forkable turns", error);
      return [];
    }
  }

  async forkFromMessage(entryId: string): Promise<boolean> {
    if (!this.client.fork) {
      this.appendError("Turn fork unavailable", "This Pi runtime does not support forking from an earlier turn.");
      return false;
    }
    try {
      const result = await this.client.fork(entryId);
      if (result.cancelled) {
        this.append("notice", "Turn fork cancelled", "The current branch remains active.");
        return false;
      }
      await this.reloadSession(true);
      this.surface.setEditorText(result.text);
      this.append("notice", "Fork ready", "The earlier question is in the composer. Edit it, then send it to begin the branch.");
      return true;
    } catch (error) {
      this.appendError("Could not fork from turn", error);
      return false;
    }
  }

  async abort(): Promise<void> {
    if (!this.client.abort) return this.appendError("Stop unavailable", "This Pi runtime does not support aborting a response.");
    try {
      await this.client.abort();
      this.surface.setStreaming(null);
      this.surface.setHeaderState({ busy: false });
      this.append("notice", "Response stopped", "Your draft and conversation are preserved.");
    } catch (error) {
      this.appendError("Could not stop the response", error);
    }
  }

  private async sendUiResponse(requestId: string, response: Record<string, unknown>): Promise<void> {
    if (!this.client.respondToExtensionUI) throw new Error("The Pi runtime cannot answer extension UI requests.");
    await this.client.respondToExtensionUI({ type: "extension_ui_response", id: requestId, ...response });
  }

  handleEvent(event: unknown): void {
    const candidate = event as { type?: string } | null;
    if (!candidate || typeof candidate !== "object") return;

    switch (candidate.type) {
      case "message_update": {
        const message = (event as { message?: { role?: string; customType?: string } }).message;
        if (message?.role === "assistant") {
          const prepared = splitAssistantOpenUiDocuments(messageText(message));
          const hydrated = transcriptEntriesFromMessages([{ ...message, content: prepared.content }]);
          const entry = hydrated.find((item) => item.kind === "assistant");
          if (entry) this.surface.setStreaming({ ...entry, id: "assistant-streaming" });
        }
        return;
      }
      case "message_end": {
        const message = (event as { message?: { role?: string; customType?: string } }).message;
        if (message?.role === "assistant") {
          this.surface.setStreaming(null);
          const prepared = splitAssistantOpenUiDocuments(messageText(message));
          const entries = transcriptEntriesFromMessages([{ ...message, content: prepared.content }]);
          for (const entry of entries) this.surface.appendEntry({ ...entry, id: this.nextId(entry.kind) });
          for (const document of prepared.documents) this.activateUiDocument(document);
        } else if (message?.role === "custom" && message.customType === TUI_SUBMISSION_MESSAGE) {
          for (const entry of transcriptEntriesFromMessages([message])) this.surface.appendEntry({ ...entry, id: this.nextId(entry.kind) });
        }
        return;
      }
      case "tool_execution_start": {
        const { toolName, args } = event as { toolName?: string; args?: unknown };
        if (toolName) {
          const summary = briefArgs(args);
          this.append("tool", toolName, summary || "Running…");
        }
        return;
      }
      case "tool_execution_end": {
        const { toolName, result, isError } = event as { toolName?: string; result?: unknown; isError?: boolean };
        if (!toolName) return;
        if (isError) {
          this.appendError(`${toolName} failed`, result);
          return;
        }
        if (!hasMeaningfulToolResult(result)) {
          this.append("error", `${toolName} failed`, MISSING_TOOL_RESULT_MESSAGE);
          return;
        }
        this.celebrate(gradedQuizCelebration(toolName, result));
        if (carriesUiDocument(toolName, result)) {
          const adapted = adaptToolResultToUiDocument(toolName, result);
          if (adapted.ok) {
            this.activateUiDocument(adapted.document);
            return;
          }
          this.append("error", "Interactive document needs attention", adapted.recovery.message);
          return;
        }
        const card = toolResultCard(toolName, result);
        if (card) this.append("artifact", card.heading, card.body.join("\n"));
        else this.append("tool", `${toolName} completed`, messageText(result) || "Completed");
        return;
      }
      case "agent_start":
        this.surface.setHeaderState({ busy: true });
        return;
      case "agent_end":
        this.surface.setHeaderState({ busy: false });
        return;
      case "extension_ui_request":
        this.handleUiRequest(event as UiRequestEvent);
        return;
      case "ui_document": {
        const { document } = event as { document?: unknown };
        this.activateUiDocument(document);
        return;
      }
      default:
        return;
    }
  }

  private activateUiDocument(candidate: unknown): void {
    const adapted = adaptUiDocument(candidate);
    if (!adapted.ok) {
      this.append("error", "Interactive document needs attention", adapted.recovery.message);
      return;
    }
    this.activeDocument = adapted.document;
    this.lastUndeliveredAction = null;
    const presentation = uiDocumentPresentation(adapted.document);
    this.append("artifact", presentation.heading, presentation.body.join("\n"));
    this.surface.setUiDocument(adapted.document, this.documentControls(adapted.document));
  }

  private actionKey(document: UiDocument, nodeId: string, type: UiAction["type"]): string {
    this.actionSequence += 1;
    return `tui-ui-${this.actionNonce}-${document.id}-${document.revision}-${nodeId}-${type}-${this.actionSequence}`;
  }

  private action(document: UiDocument, nodeId: string, type: UiAction["type"], fields: Record<string, unknown>): UiAction {
    return {
      schemaVersion: UI_CONTRACT_VERSION,
      type,
      documentId: document.id,
      documentRevision: document.revision,
      nodeId,
      idempotencyKey: this.actionKey(document, nodeId, type),
      ...fields,
    } as UiAction;
  }

  private refreshDocumentControls(): void {
    if (this.activeDocument) this.surface.setUiDocument(this.activeDocument, this.documentControls(this.activeDocument));
  }

  private async dispatchUiAction(action: UiAction): Promise<void> {
    const document = this.activeDocument;
    if (!document || document.id !== action.documentId || document.revision !== action.documentRevision) {
      this.append("error", "Document changed", "The action was not sent because the displayed document is no longer current. Your entered work is preserved.");
      this.lastUndeliveredAction = action;
      this.refreshDocumentControls();
      return;
    }
    if (!this.uiActionDispatcher) {
      this.append("error", "Action delivery unavailable", "This OpenTUI host has no injected action dispatcher. Your entered work is preserved for retry on a capable host.");
      this.lastUndeliveredAction = action;
      this.refreshDocumentControls();
      return;
    }
    const prediction = action.type === "complete-quiz" ? this.quizAttempts.get(action.nodeId)?.controller : undefined;
    try {
      const result = await this.uiActionDispatcher.dispatch(action, document);
      if (!validateUiActionCorrelation(action, result, document)) {
        throw new Error("The action response did not correlate with the active document.");
      }
      if (result.status === "completed" && action.type === "complete-quiz") {
        try { await prediction?.collectCommitted(action, document); }
        catch { this.append("notice", "Quiz evidence unavailable", "Your answer was delivered. Prediction evidence could not be saved."); }
      }
      // A delayed response must not replace a newly selected session/document.
      if (this.activeDocument !== document) return;
      this.applyUiActionResult(action, result);
      if (result.status === "completed") this.celebrate(actionCelebration(action, document));
    } catch (error) {
      if (this.activeDocument !== document) return;
      this.lastUndeliveredAction = action;
      this.appendError("Interactive action was not delivered", error);
      this.append("notice", "Entered work preserved", "Use “Retry last entered action” from document actions after the delivery issue is resolved.");
      this.refreshDocumentControls();
    }
  }

  private applyUiActionResult(action: UiAction, result: UiActionResult): void {
    if (result.status === "completed" && result.resultingDocument) {
      this.activeDocument = result.resultingDocument;
      this.lastUndeliveredAction = null;
      const presentation = uiDocumentPresentation(result.resultingDocument);
      this.append("artifact", presentation.heading, presentation.body.join("\n"));
      this.surface.setUiDocument(result.resultingDocument, this.documentControls(result.resultingDocument));
      return;
    }
    if (result.status === "accepted") {
      this.lastUndeliveredAction = null;
      this.append("notice", "Action accepted", result.message || "Keating accepted this action and will update the document when ready.");
      this.refreshDocumentControls();
      return;
    }
    this.lastUndeliveredAction = action;
    this.append(result.status === "rejected" ? "error" : "notice", result.status === "rejected" ? "Action rejected" : "Action can be retried", result.message || "Your entered work is preserved.");
    this.refreshDocumentControls();
  }

  private control(id: string, label: string, run: () => Promise<void>, description?: string): UiDocumentControl {
    return { id, label, ...(description ? { description } : {}), run };
  }

  private documentControls(document: UiDocument): UiDocumentControl[] {
    this.reconcileQuizAttempts(document);
    const controls: UiDocumentControl[] = [];
    if (document.lifecycle === "failed" || document.lifecycle === "cancelled") {
      controls.push(this.control(`retry-${document.id}`, "Retry document", async () => {
        await this.dispatchUiAction(this.action(document, document.nodes[0]?.id || document.id, "retry", {}));
      }, "Retry the failed or cancelled document without losing entered work."));
    }
    if (this.lastUndeliveredAction && this.lastUndeliveredAction.documentId === document.id && this.lastUndeliveredAction.documentRevision === document.revision) {
      controls.push(this.control(`retry-last-${this.lastUndeliveredAction.idempotencyKey}`, "Retry last entered action", async () => {
        await this.dispatchUiAction(this.lastUndeliveredAction!);
      }, "Replays the exact saved action and idempotency key."));
    }
    if (document.lifecycle === "ready") for (const node of document.nodes) controls.push(...this.nodeControls(document, worded(node, this.words)));
    // Below everything there is to learn from: the first of these is what Enter does.
    if (this.quizOptions.exportQuizPerformanceEvidence && this.knownQuizDocuments.has(JSON.stringify([document.id, document.createdAt]))) controls.push({ ...this.control("quiz-evidence-export", "Export quiz prediction evidence", async () => {
      try {
        const result = await this.quizOptions.exportQuizPerformanceEvidence!(document.id);
        this.append("notice", "Quiz prediction evidence exported", result.path);
      } catch { this.append("notice", "Export unavailable", "Quiz prediction evidence could not be exported."); }
    }), aside: true });
    return controls;
  }

  private nodeControls(document: UiDocument, node: UiDocumentNode): UiDocumentControl[] {
    switch (node.type) {
      case "question":
        return [this.control(`question-${node.id}`, node.choices?.length ? "Answer question" : "Write answer", async () => {
          const action = await this.questionAction(document, node);
          if (action) await this.dispatchUiAction(action);
        }, node.prompt)];
      case "question-group": {
        const kept = this.kept(node);
        const answer = async () => this.handIn(node, await this.questionGroupAction(document, node));
        return [
          this.control(`question-group-${node.id}`, "Submit question group", answer, kept ?? (node.title || "Answer every question, then submit once.")),
          ...(kept ? [this.startAgain(node, answer)] : []),
        ];
      }
      case "quiz": {
        if (node.mode === "exam") return [];
        const attempt = this.quizAttempt(document, node.id);
        const current = () => this.activeDocument === document && JSON.stringify(document) === this.quizSource && this.quizAttempts.get(node.id) === attempt;
        const kept = this.kept(node);
        const take = async () => {
          if (!current() || attempt.busy) return;
          attempt.busy = true;
          this.touchQuiz(attempt);
          this.refreshDocumentControls();
          try {
            const action = await this.quizAction(document, node);
            if (!action || !current()) return;
            try { await attempt.controller?.prepareSubmission(action); }
            catch { this.disableQuizEvidence(attempt); this.append("notice", "Quiz evidence unavailable", "Your answer can still be submitted."); }
            if (current()) await this.dispatchUiAction(action);
          } finally {
            attempt.busy = false;
            this.refreshDocumentControls();
            if (current()) this.tellWhatIsKept(node);
          }
        };
        return [
          this.control(`quiz-${node.id}`, `Take quiz: ${node.title}`, take, kept),
          ...(kept ? [this.startAgain(node, take)] : []),
          ...(attempt.controller && !attempt.touched && !attempt.estimated ? [this.control(`quiz-estimate-${node.id}`, `Estimate before answering: ${node.title}`, async () => {
            if (!current() || attempt.busy || attempt.touched || attempt.estimated) return;
            attempt.busy = true;
            try {
              const result = await attempt.controller!.estimate();
              if (!current() || attempt.touched) return;
              if (result.ok) {
                attempt.estimated = true;
                this.append("notice", "Quiz prediction", `Model estimate, correct without in-app hints: ${result.expectedCorrect.toFixed(1)} of ${result.itemCount}. This is an estimate, not a grade.`);
              } else this.append("notice", "Prediction unavailable", result.reason);
            } catch { this.append("notice", "Prediction unavailable", "You can continue answering the quiz."); }
            finally { attempt.busy = false; this.refreshDocumentControls(); }
          }, "Estimate from your learning history before opening answers or hints.")] : []),
          ...node.questions.filter((question) => question.hint).map((question) => this.control(`quiz-hint-${node.id}-${question.id}`, `Reveal hint: ${question.prompt}`, async () => {
            if (!current() || attempt.busy) return;
            attempt.busy = true;
            this.touchQuiz(attempt);
            // Record use before exposing text, including if the dialog is cancelled.
            try { attempt.controller?.hint(question.id); } catch { this.disableQuizEvidence(attempt); }
            this.refreshDocumentControls();
            let next: string | undefined;
            try { next = await this.surface.presentSelect(`Hint: ${question.prompt}`, [kept ? "Go on with the quiz" : "Take the quiz"], question.hint!); }
            finally { attempt.busy = false; this.refreshDocumentControls(); }
            if (next !== undefined) await take();
          })),
        ];
      }
      case "goal":
        return node.steps.filter((step) => step.status !== "done").map((step) => this.control(`goal-${node.id}-${step.id}`, `Complete goal step: ${step.title}`, async () => {
          await this.dispatchUiAction(this.action(document, node.id, "complete-goal-step", { stepId: step.id }));
        }));
      case "study-plan":
        return this.planItems(node.items ?? []).map((item) => this.control(`plan-${node.id}-${item.id}`, `${item.status === "done" ? "Reopen" : "Complete"} plan item: ${item.title}`, async () => {
          await this.dispatchUiAction(this.action(document, node.id, "complete-plan-item", { itemId: item.id, completed: item.status !== "done" }));
        }));
      case "notes":
        return [this.control(`notes-${node.id}`, `Edit notes: ${node.title}`, async () => {
          const value = await this.surface.presentEditor(node.title, node.value);
          if (value === undefined) return;
          await this.dispatchUiAction(this.action(document, node.id, "update-notes", { value }));
        }, "Esc keeps the typed text in the composer.")];
      case "deck": {
        const count = node.cards.length;
        if (count === 0) return [];
        const kept = this.kept(node);
        const review = async () => this.handIn(node, await this.deckCompletionAction(document, node));
        const all = [
          this.control(`deck-complete-${node.id}`, `Complete deck: ${node.title}`, review, kept ?? `${count} card${count === 1 ? "" : "s"}, one after another`),
          ...(kept ? [this.startAgain(node, review)] : []),
        ];
        const each = node.cards.map((card) => this.control(`deck-rate-${node.id}-${card.id}`, `Rate card: ${card.front}`, async () => {
          const recall = await this.surface.presentCard(`Recall\n${card.front}`, card.back);
          if (recall) await this.dispatchUiAction(this.action(document, node.id, "rate-card", { cardId: card.id, rating: recall.rating }));
        }));
        // Where there are several, going through all of them is what Enter does.
        return count > 1 ? [...all, ...each] : [...each, ...all];
      }
      case "artifact":
      case "image":
      case "media":
        return [this.control(`save-${node.id}`, `Save ${node.type}: ${node.resource.title}`, async () => {
          await this.dispatchUiAction(this.action(document, node.id, "save-artifact", {}));
        })];
      case "handoff":
        return [this.control(`handoff-${node.id}`, `Open handoff: ${node.target}`, async () => {
          await this.dispatchUiAction(this.action(document, node.id, "open-handoff", {}));
        }, node.context)];
      case "concept-map":
        return [this.control(`map-handoff-${node.id}`, "Map handoff", async () => {
          this.append("notice", "Mermaid map handoff", `The terminal preserved this Mermaid source without executing it. Open on web or desktop to render it.\n\n${node.source}`);
        }, "The original source remains available; terminal never executes Mermaid.")];
      default:
        return [];
    }
  }

  /** Send what the learner has worked through, or say how much of it is kept when they turned away. */
  private async handIn(node: QuestionsNode | DeckNode, action: UiAction | undefined): Promise<void> {
    if (action) return this.dispatchUiAction(action);
    this.refreshDocumentControls();
    this.tellWhatIsKept(node);
  }

  /** How far the learner had got with these questions or cards before they turned away. */
  private kept(node: QuestionsNode | DeckNode): string | undefined {
    if (node.type === "deck") {
      const rated = this.rounds.get(node.id)?.length;
      return rated ? `${rated} of ${node.cards.length} rated` : undefined;
    }
    const answered = this.sittings.get(node.id)?.responses.length;
    return answered ? `${answered} of ${node.questions.length} answered` : undefined;
  }

  private tellWhatIsKept(node: QuestionsNode | DeckNode): void {
    const kept = this.kept(node);
    if (kept) this.surface.setStatus(`${kept} · ^U goes on from there`);
  }

  private startAgain(node: QuestionsNode | DeckNode, run: () => Promise<void>): UiDocumentControl {
    return this.control(`start-again-${node.id}`, `Start again from the first ${node.type === "deck" ? "card" : "question"}`, async () => {
      this.sittings.delete(node.id);
      this.rounds.delete(node.id);
      await run();
    });
  }

  private planItems(items: readonly UiStudyPlanItem[]): UiStudyPlanItem[] {
    return items.flatMap((item) => [{ id: item.id, title: item.title, status: item.status }, ...this.planItems(item.children ?? [])]);
  }

  private async questionAction(document: UiDocument, question: UiQuestion): Promise<UiAction | undefined> {
    const response = await this.respond(question, `${question.header || "Your answer"}\n${question.prompt}`);
    if (!response) return undefined;
    switch (response.type) {
      case "choice": return this.action(document, question.id, "choose-option", { optionIds: response.optionIds });
      case "rows": return this.action(document, question.id, "submit-answer", { answer: response.rows });
      case "order": return this.action(document, question.id, "submit-answer", { answer: response.items });
      case "blanks": return this.action(document, question.id, "submit-answer", { answer: response.answers });
      case "text": return this.action(document, question.id, "submit-answer", { answer: response.answer });
    }
  }

  /** Take the learner through one question, in the way its kind asks for; undefined when they turn away from it. */
  private async respond(question: UiQuestion, title: string): Promise<UiQuestionGroupResponse | undefined> {
    const { id: questionId, kind, max, min } = question;
    if (kind === "classification" || kind === "matching") {
      const rows = await this.questionRows(question, title);
      return rows && { questionId, type: "rows", rows };
    }
    if (kind === "ordering") {
      const items = await this.orderItems(question, title);
      return items && { questionId, type: "order", items };
    }
    if (question.choices?.length) {
      const optionIds = await this.selectQuestionChoices(question, title);
      return optionIds && { questionId, type: "choice", optionIds };
    }
    if (kind === "blanks" || kind === "fill_in") {
      const answers = await this.fillBlanks(question, title);
      return answers && { questionId, type: "blanks", answers };
    }
    const range = min === undefined || max === undefined ? undefined : `A number from ${min} to ${max}.`;
    const answer = await this.surface.presentEditor(title, undefined, range);
    return answer === undefined ? undefined : { questionId, type: "text", answer };
  }

  /** The blanks of a question, a line for each. Asked again, with what was written, until there are as many lines as blanks. */
  private async fillBlanks(question: UiQuestion, title: string): Promise<string[] | undefined> {
    const count = question.blanks?.length || 1;
    let written: string | undefined;
    let message = count > 1 ? `Write one line for each of the ${count} blanks.` : undefined;
    while (true) {
      written = await this.surface.presentEditor(title, written, message);
      if (written === undefined) return undefined;
      const answers = written.split("\n").map((line) => line.trim());
      while (answers.length > count && answers.at(-1) === "") answers.pop();
      if (answers.length === count) return answers;
      message = `That was ${answers.length} line${answers.length === 1 ? "" : "s"}. ${count === 1 ? "The blank takes one." : `Write one for each of the ${count} blanks.`}`;
    }
  }

  /** The items of a question, picked one after another; the last falls into place by itself. */
  private async orderItems(question: UiQuestion, title: string): Promise<string[] | undefined> {
    const left = [...question.items ?? []];
    const order: string[] = [];
    while (left.length > 1) {
      const options = left.map((item) => this.words(item));
      const places = [...order.map((item) => this.words(item)), order.length === 0 ? "What comes first?" : "What comes next?"];
      const chosen = await this.surface.presentSelect(title, options, places.map((place, index) => `${index + 1}. ${place}`).join("\n"));
      if (chosen === undefined) return undefined;
      order.push(...left.splice(options.indexOf(chosen), 1));
    }
    return [...order, ...left];
  }

  private async selectQuestionChoices(question: UiQuestion, title: string, message?: string): Promise<string[] | undefined> {
    const choices = question.choices ?? [];
    const options = choiceOptions(choices);
    if (question.multiSelect || question.kind === "multi_select") {
      const marked = await this.surface.presentChoices(title, options);
      return marked && choices.filter((_, index) => marked.includes(options[index]!)).map(({ id }) => id);
    }
    const chosen = await this.surface.presentSelect(title, options, message);
    const choice = chosen === undefined ? undefined : choices[options.indexOf(chosen)];
    return choice && [choice.id];
  }

  private async questionRows(question: UiQuestion, title: string): Promise<UiRowAnswer[] | undefined> {
    const items = question.items ?? [];
    const rows: UiRowAnswer[] = [];
    for (const [index, item] of items.entries()) {
      const choices = question.kind === "matching" && question.uniqueMatches !== false
        ? question.choices?.filter((choice) => !rows.some((row) => row.optionId === choice.id)) : question.choices;
      const place = items.length > 1 ? `${index + 1} of ${items.length} · ` : "";
      const options = await this.selectQuestionChoices({ ...question, kind: "choice", multiSelect: false, choices }, title, `${place}${this.words(item)}`);
      if (!options?.[0]) return undefined;
      let reason: string | undefined;
      if (question.requireReasons) {
        const label = choices?.find((choice) => choice.id === options[0])?.label;
        do {
          reason = await this.surface.presentInput(`Your reason\n${this.words(item)}: ${label}`);
          if (reason === undefined) return undefined;
        } while (!reason.trim());
      }
      rows.push({ item, optionId: options[0], ...(reason ? { reason } : {}) });
    }
    return rows;
  }

  /** Ask one question after another. Turning away from one keeps the answers before it, and coming back goes on from there. */
  private async sit(node: QuestionsNode): Promise<Sitting | undefined> {
    const sitting = this.sittings.get(node.id) ?? { responses: [], perQuestionMs: {}, totalMs: 0 };
    this.sittings.set(node.id, sitting);
    for (const question of node.questions.slice(sitting.responses.length)) {
      const askedAt = Date.now();
      let response = await this.respond(question, numbered(node.questions, question));
      if (response?.type === "choice" && question.allowText && node.type === "question-group") {
        const text = await this.surface.presentInput(`Optional detail\n${question.prompt}`);
        response = text === undefined ? undefined : { ...response, ...(text ? { text } : {}) };
      }
      const took = Math.max(0, Date.now() - askedAt);
      sitting.totalMs += took;
      if (!response) return undefined;
      sitting.responses.push(response);
      sitting.perQuestionMs[question.id] = took;
    }
    this.sittings.delete(node.id);
    return sitting;
  }

  private async questionGroupAction(document: UiDocument, node: Extract<UiDocumentNode, { type: "question-group" }>): Promise<UiAction | undefined> {
    const sitting = await this.sit(node);
    return sitting && this.action(document, node.id, "submit-question-group", { responses: sitting.responses });
  }

  /** Release predictions on shutdown or session replacement. */
  dispose(): void {
    for (const attempt of this.quizAttempts.values()) {
      try { attempt.controller?.dispose(); } catch { /* Optional diagnostic teardown. */ }
    }
    this.quizAttempts.clear();
    this.sittings.clear();
    this.rounds.clear();
    this.quizSource = undefined;
  }

  private rememberQuizDocument(document: UiDocument): void {
    if (document.nodes.some((node) => node.type === "quiz")) this.knownQuizDocuments.add(JSON.stringify([document.id, document.createdAt]));
  }

  private reconcileQuizAttempts(document: UiDocument): void {
    this.rememberQuizDocument(document);
    const source = JSON.stringify(document);
    if (source === this.quizSource) return;
    this.dispose();
    this.quizSource = source;
  }

  private quizAttempt(document: UiDocument, nodeId: string): TuiQuizAttempt {
    this.reconcileQuizAttempts(document);
    let attempt = this.quizAttempts.get(nodeId);
    if (!attempt) {
      attempt = { touched: false, estimated: false, busy: false };
      this.quizAttempts.set(nodeId, attempt);
      const source = this.quizSource;
      const captured = attempt;
      try { attempt.controller = this.quizOptions.createQuizPerformance?.(structuredClone(document), nodeId,
        () => this.quizSource === source && !!this.activeDocument && JSON.stringify(this.activeDocument) === source && this.quizAttempts.get(nodeId) === captured); }
      catch { /* Optional evidence must not prevent practice. */ }
      if (source && this.exposedQuizSources.has(createHash("sha256").update(source).digest("hex"))) this.touchQuiz(attempt);
    }
    return attempt;
  }

  private disableQuizEvidence(attempt: TuiQuizAttempt): void {
    try { attempt.controller?.dispose(); } catch { /* Optional diagnostic teardown. */ }
    attempt.controller = undefined;
  }

  private touchQuiz(attempt: TuiQuizAttempt): void {
    if (this.quizSource) this.exposedQuizSources.add(createHash("sha256").update(this.quizSource).digest("hex"));
    // Any interaction with this document makes a later fresh estimate ineligible.
    for (const target of new Set([attempt, ...this.quizAttempts.values()])) {
      if (target.touched) continue;
      target.touched = true;
      try { target.controller?.touch(); }
      catch { this.disableQuizEvidence(target); }
    }
  }

  private async quizAction(document: UiDocument, node: Extract<UiDocumentNode, { type: "quiz" }>): Promise<UiAction | undefined> {
    const sitting = await this.sit(node);
    if (!sitting) return undefined;
    const answers = sitting.responses.map((response): UiQuizResponse => ({ questionId: response.questionId, answer: answerForQuizResponse(response) }));
    const partialCredits: Record<string, number> = {};
    const pendingGradeQuestionIds: string[] = [];
    for (const [index, question] of node.questions.entries()) {
      const credit = question.mathProblem ? undefined : objectiveCredit(question, answers[index]!.answer);
      if (credit === undefined) pendingGradeQuestionIds.push(question.id);
      partialCredits[question.id] = credit ?? 0;
    }
    return this.action(document, node.id, "complete-quiz", {
      resultId: `tui-quiz-${this.actionNonce}-${document.id}-${node.id}-${this.actionSequence + 1}`,
      answers,
      score: Object.values(partialCredits).filter((credit) => credit === 1).length,
      partialCreditPoints: Object.values(partialCredits).reduce((sum, credit) => sum + credit, 0),
      partialCredits,
      timing: { totalMs: sitting.totalMs, perQuestionMs: sitting.perQuestionMs },
      flaggedQuestionIds: [],
      pendingGradeQuestionIds,
      skippedQuestionIds: [],
    });
  }

  /** Go through a deck card by card. Stopping keeps the ratings so far, and coming back goes on from there. */
  private async deckCompletionAction(document: UiDocument, node: DeckNode): Promise<UiAction | undefined> {
    const ratings = this.rounds.get(node.id) ?? [];
    this.rounds.set(node.id, ratings);
    for (const [index, card] of [...node.cards.entries()].slice(ratings.length)) {
      const recall = await this.surface.presentCard(`Card ${index + 1} of ${node.cards.length}\n${card.front}`, card.back);
      if (!recall) return undefined;
      const { rating, at } = recall;
      const { next, appliedIntervalDays } = applyReview(initialSrsState(at), rating, at);
      ratings.push({ cardId: card.id, rating, appliedIntervalDays, easeAfter: next.ease });
    }
    this.rounds.delete(node.id);
    return this.action(document, node.id, "complete-deck", {
      ratings,
      summary: { reviewed: ratings.length, lapses: ratings.filter(({ rating }) => rating === 0).length },
    });
  }

  private handleUiRequest(request: UiRequestEvent): void {
    switch (request.method) {
      case "notify":
        if (request.message?.startsWith(PI_UI_ACTION_RESULT_PREFIX)) return;
        if (request.message) this.append(request.notifyType === "error" ? "error" : "notice", "Keating", sanitizeDiagnostic(request.message));
        return;
      case "setStatus":
        this.surface.setStatus(request.statusText || "Ready");
        return;
      case "set_editor_text":
        if (typeof request.text === "string") this.surface.setEditorText(request.text);
        return;
      case "setWidget":
        if (request.widgetKey) this.surface.setWidget(request.widgetKey, request.widgetLines, request.widgetPlacement);
        return;
      case "setTitle":
        if (request.title) this.surface.setTitle(request.title);
        return;
      case "select":
      case "confirm":
      case "input":
      case "editor":
        if (request.id) this.enqueueDialog(request as UiRequestEvent & { id: string });
        return;
      default:
        this.append("error", "Unsupported Pi UI request", `${request.method || "unknown"}. The request was cancelled explicitly.`);
        if (request.id) {
          void this.sendUiResponse(request.id, { cancelled: true, reason: "unsupported_ui_request" }).catch((error) => {
            this.appendError("Could not answer UI request", error);
          });
        }
        return;
    }
  }

  private enqueueDialog(request: UiRequestEvent & { id: string }): void {
    this.uiQueue = this.uiQueue
      .then(() => this.presentDialog(request))
      .catch((error) => {
        this.appendError("UI request failed", error);
      });
  }

  private async presentDialog(request: UiRequestEvent & { id: string }): Promise<void> {
    const [, level = "", question] = QUIZ_QUESTION.exec(request.title ?? "") ?? [];
    // Any other dialog may be asking leave to run a command, which has to be read to the letter.
    const words = question ? this.words : (text: string) => text;
    const title = question ? `${level[0]!.toUpperCase()}${level.slice(1)}\n${words(question)}` : request.title ?? "";
    try {
      switch (request.method) {
        case "select": {
          const options = request.options ?? [];
          const printed = options.map(words);
          const chosen = await this.surface.presentSelect(title, printed);
          await this.sendUiResponse(request.id, chosen === undefined ? { cancelled: true } : { value: options[printed.indexOf(chosen)] ?? chosen });
          return;
        }
        case "confirm": {
          const confirmed = await this.surface.presentConfirm(title, request.message ?? "");
          await this.sendUiResponse(request.id, confirmed === undefined ? { cancelled: true } : { confirmed });
          return;
        }
        case "input": {
          const value = await this.surface.presentInput(title, request.placeholder);
          await this.sendUiResponse(request.id, value === undefined ? { cancelled: true } : { value });
          return;
        }
        case "editor": {
          const value = await this.surface.presentEditor(title, request.prefill);
          await this.sendUiResponse(request.id, value === undefined ? { cancelled: true } : { value });
          return;
        }
        default:
          await this.sendUiResponse(request.id, { cancelled: true });
      }
    } catch (error) {
      await this.sendUiResponse(request.id, { cancelled: true }).catch(() => {});
      throw error;
    }
  }
}
