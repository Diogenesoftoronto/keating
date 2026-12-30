import "../pages/chat/chat-surface.css";
import { createPortal } from "react-dom";
import { useMediaQuery } from "../hooks/use-media-query";
import { animate } from "motion";
import { setCursorBusy } from "../design-system/cursors";
import { EASE, SPRING, motionAllowed } from "../design-system/motion";
import { ShaderSurface } from "../design-system/shaders";
import { KeatingBot } from "./KeatingBot";
import { Chip, Prose } from "../design-system/kit";
import { KeatingGlyph, playGlyph } from "../design-system/glyphs";
import { ChatStorageLine } from "./chat/storage-line";
import { ChatSaveTrouble } from "./chat/ChatSaveTrouble";
import { QuestionFeedbackCues, QuestionFeedbackScope, QuestionFeedbackTip } from "./chat/QuestionFeedback";
import { clearPendingChatTurn } from "../notorganic-provider/pending-chat-turn";
import { learnerTurnFailedBeforeSubmission, prepareMessagesForRetry } from "../hooks/session-recovery";
import { LearningSourcePassage } from "./LearningIntelligenceDiagnostics";
import { MessageDiagnostics } from "./JudgementDiagnostics";
import type { TeachingAdjustmentController } from "../keating/judgement/teaching-adjustment";
import { LearningReferenceScope } from "./LearningReferenceLink";
import { ConstraintPlanChips } from "./ConstraintPlanChips";
import { PLAN_AROUND_CONSTRAINT_EVENT } from "../keating/learning-intelligence/outlook";
import { learningMessageId, learningMessageText, learningRowSourceIds } from "../keating/learning-intelligence/source-navigation";
import { observeOpenUIRenderedRow } from "../keating/openui/render-diagnostics";
import { observeNativeToolCards } from "../keating/openui/native-page-render";
import { nativeRowOrigins } from "../keating/openui/native-page-evidence";
import { isPrivateForkContextMessage } from "../keating/private-fork-provenance";
import { ImportedPrivateForkContext } from "./private-fork/ImportedPrivateForkContext";
import {
  assistantTextParts,
  flueReplyPartStart,
  interleaveLocalRows,
  textFromContent,
  mergeConsecutiveAssistantMessages,
  visibleFlueMessages,
} from "./assistant-chat-messages";
import {
  generatedImageTagPattern,
  goalTagPattern,
  parseInteractiveSegments,
  questionTagPattern,
  quizTagPattern,
} from "./interactive-segments";
import type { FlueConversationMessage } from "@flue/sdk";
import "./keating-interaction-motion.css";
import { chatMascotState } from "./chat-mascot-state";
import { useQuestionViewport } from "./chat/question-viewport";
import { ChatMascotMenu } from "./ChatMascotMenu";
import { CodeSpans } from "./lesson/CodeSpans";
import { habitLesson } from "../keating/habits/lesson";
import "./chat-mascot.css";
import { DraftReviewStatus } from "./DraftReviewStatus";
import { receiptTimestamps, TurnProcessSummary, TurnProgressCard, useSearchStepCovered } from "./TurnProgress";
import { clearTeachingDraftContents, getTeachingDraftStatus, subscribeTeachingDraftStatus, teachingDraftIsActive } from "../keating/judgement/draft-status";
import { applyLandingDraft } from "../lib/landing-draft";
import { prepareAudioAttachment } from "../lib/audio-attachment";
import type { FlueConversation, KeatingFlueConversationMessage } from "../keating/flue/conversation";
import {
  createContext,
  forwardRef,
  lazy,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useImperativeHandle,
  memo,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { Key, ReactNode } from "react";
const DeveloperChatDetails = createContext(false);
/** Tells the cursor layer while a reply is being written, so its pixel turns. */
function CursorBusySignal() {
  const running = useAuiState(({ thread }) => thread.isRunning);
  useEffect(() => {
    setCursorBusy(running);
    return () => setCursorBusy(false);
  }, [running]);
  return null;
}
const ActiveDraftStatus = createContext<ReturnType<typeof getTeachingDraftStatus>>(null);
import type {
  AgentMessage,
  ThinkingLevel,
} from "@earendil-works/pi-agent-core";
import type { Api, Model } from "@earendil-works/pi-ai/compat";
import { effectiveThinkingLevel, supportedThinkingOptions } from "./thinking-level";
import {
  AssistantRuntimeProvider,
  AttachmentPrimitive,
  AuiIf,
  ComposerPrimitive,
  MessagePrimitive,
  ThreadPrimitive,
  type AppendMessage,
  type Attachment,
  type AttachmentAdapter,
  type ThreadMessageLike,
  useAui,
  useAuiState,
  useExternalStoreRuntime,
} from "@assistant-ui/react";
import ReactMarkdown from "react-markdown";
import type { Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import "katex/dist/katex.min.css";
import { css, cx } from "../../styled-system/css";

import type {
  ChatPanelHandle,
  ChatPanelSetupCallbacks,
} from "../types/chat-panel";
import { usePostHog } from "@posthog/react";
import {
  loadKeatingUiSettings,
  subscribeKeatingUiSettings,
} from "../keating/ui-settings";
import { QuizRenderer } from "./QuizRenderer";
import {
  foldedToolResult,
  hasMeaningfulToolResult,
  MISSING_TOOL_RESULT_MESSAGE,
  resolveToolVisualState,
  toolCallEndedWithoutResult,
  toolCallIsPending,
} from "./tool-lifecycle";
import type { QuizResult } from "./QuizRenderer";
import { QuizSessionPanel } from "./QuizSessionPanel";
import { QuizResultCard } from "./QuizResultCard";
import { Spinner } from "./Spinner";
import { ImageGenerationRetryButton } from "./ImageGenerationRetryButton";
import { SceneRenderer } from "./SceneRenderer";
import { AnimatedScene, parseAnimationPayload } from "./AnimatedScene";
import { CodeExplainerCard } from "./code-explainer/CodeExplainerCard";
import { TutorInteractivePage } from "./interactive/TutorInteractivePage";
import { QuestionRenderer, normalizeQuestionForm } from "./QuestionRenderer";
import type { QuestionFormData } from "./QuestionRenderer";
import { GoalRenderer } from "./GoalRenderer";
import { normalizeGoal } from "../keating/goals";
import type {
  Quiz,
  QuizGradePayload,
  QuizQuestionGrade,
} from "../keating/core";
import { KeatingStorage } from "../keating/storage";
import type { PlanRevisionProposal } from "../keating/plan-revisions";
import { PlanRevisionCard } from "./PlanRevisionCard";
import { recordAssistantPresentations } from "../keating/judgement/active-work-host";
import { registerQuestionSourceRow } from "../keating/judgement/previous-question-presentation";
import { recordWebActivityPresentation } from "../keating/judgement/activity-learning";
import { parseReviewNotice, SAVED_GRADE_EXPLANATION_NOTICE, stripReviewNotice, withheldSummary } from "../keating/judgement/review-notice";
import { RetryTurnContext, WithheldReplyRecovery } from "./WithheldReplyRecovery";
import { ReviewNoticeCard, UnverifiedBadge, unsourcedClaimTip } from "./ReviewNoticeCard";
import { getClaimCheck, subscribeClaimChecks } from "../keating/judgement/claim-citation-store";
import {
  QuizGradesContext,
  type QuizGradesContextValue,
} from "./quiz-grades-context";
import {
  KEATING_VOICE_TOOL_NAME,
} from "../keating/speech";
import { type LiveTranscriptTurn } from "../keating/live-transcript";
import { liveTurnsWithBoard, type LiveBoardCard } from "../keating/live-board";
import {
  IMAGE_PROGRESS_EVENT,
  type ImageProgressDetail,
} from "../keating/image-stream";
import {
  ANIMATION_PROGRESS_EVENT,
  type AnimationProgressDetail,
} from "../keating/tool-arg-stream";
import { JsonCrackBlock } from "./JsonCrackBlock";
import { MessageSearchCitations, MessageWebSearchPart, WebSearchCitations } from "./WebSearchPart";
import { isWebSearchToolName, splitSearchSources } from "./web-search-result";
import { RetryResponseButton } from "./RetryResponseButton";
import { Button as RecoveryButton } from "../design-system/kit";
import { FailedResponseRecovery } from "./FailedResponseRecovery";
import { readHostedFailure } from "../notorganic-provider/gateway-failure";
import { draftFailureReachedOutputLimit, TUTOR_OUTPUT_LIMIT_NOTICE } from "../keating/judgement/draft-failure";
import { NotOrganicCreditRecovery } from "./NotOrganicCreditRecovery";
import { ProviderAuthRecovery } from "./ProviderAuthRecovery";
import { ErrorDiagnosticsActions } from "./ErrorDiagnosticsActions";
import { FlashcardRenderer } from "./FlashcardRenderer";
import type { FlashcardDeck } from "../keating/srs";
import { MermaidRenderer } from "./MermaidRenderer";
import { MarkdownBlock } from "./MarkdownBlock";
import { SnippetDiscussionContext } from "./DiscussSnippetRun";
import { normalizeLatexDelimiters } from "./MarkdownBlock";
import {
  pickDiverseStarterPrompts,
  STARTER_PROMPTS,
  type StarterPrompt,
} from "../keating/starter-prompts";
import { getTailoredOpening } from "../keating/tailored-opening";
import {
  openUISegmentIsStreaming,
  parseOpenUIMessageSegments,
  stripOpenUIPrograms,
} from "../keating/openui/segments";
import {
  KeatingOpenUIActionProvider,
  KeatingOpenUIRenderer,
} from "../keating/openui/renderer";
import type { OpenUIDocumentScope } from "../keating/openui/types";
import { handsOnFirstLayout } from "../keating/openui/hands-on-first";
import { HandsOnExplanation } from "./chat/HandsOnExplanation";
import { parseLearnerResponse } from "../keating/learner-response";
import { useEarlySends } from "./chat/useEarlySends";
import { useLearnerDelivery } from "./chat/useLearnerDelivery";
import { useQuizConversationEvents } from "./chat/useQuizConversationEvents";
import { useGoogleKeyForUrls, useLoadingStep } from "./chat/thread-status";
import { quizSubmittedDetail } from "./chat/quiz-conversation";
import { LearnerResponseReview } from "./LearnerResponseReview";
import { LearnerQuotedText, QuoteComposerPreview, QuoteMessageButton, QuoteSelectionControl, sendWithDraftQuotes } from "./chat/QuoteParts";
import { answerOpenCardFromComposer } from "../keating/openui/chat-answer-host";
import { NEXT_QUESTION_PROMPT } from "../keating/judgement/next-question-suggestions";
import { NextQuestionChip } from "./chat/NextQuestionChip";
import { ReaderContext, ReaderReply, type ReaderPanel } from "./documents/ReaderReply";
import { passageQuoteDisplayText } from "../keating/passage-quote";
import { classifyLlmError, type LlmErrorDetails } from "../core/api-retry";
import { ATTACHMENT_DETAIL_PARAM, ATTACHMENT_DOCUMENT_FIELD, ATTACHMENT_DOCUMENT_PARAM, ATTACHMENT_PREVIEW_FIELD, attachmentCardOf, attachmentDetail, attachmentDocumentOf, attachmentPreviewOf, attachmentSegments, attachmentText } from "../keating/attachment-text";
import { readPdfAttachment, readPdfPreview } from "../keating/pdf-attachment";
import { attachmentReadOf, forgetAttachmentRead, readAttachment, subscribeAttachmentReads } from "../keating/documents/attachment-reads";
import { OcrConsent } from "./documents/OcrConsent";
import { hasOcrConsent } from "../keating/documents/ocr-consent";
import { progressLabel } from "../keating/documents/types";
import { composerIconButtonClass, srInteractiveClass } from "./chat/composer-styles";
import { SpeechComposerControl } from "./chat/SpeechComposerControl";
import {
  classifyError,
  diagnosticsSummaryForFailure,
  VOICE_ERROR_PATTERNS,
  type ClassifiedError,
} from "./chat/error-classification";

const AuthErrorContext = createContext<(provider: string) => Promise<boolean>>(
  () => Promise.resolve(false),
);
const quizGradeStorage = new KeatingStorage();
const LIVE_PRESENTATION_WINDOW_MS = 2 * 60_000;

const capturedApiErrorKeys = new Set<string>();
const MAX_CAPTURED_API_ERROR_KEYS = 256;

const mutedTextClass = css({ color: "var(--muted-foreground)" });
const foregroundTextClass = css({ color: "var(--foreground)" });
const pulseClass = css({
  animation: "pulse 2s cubic-bezier(0.4, 0, 0.6, 1) infinite",
});
// Quiet icon buttons: no box and no fill on hover. The glyph's accent part lights and moves,
// and `k-bloom` adds the halftone bloom behind it.
const iconButtonClass = cx("k-bloom", css({
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  borderRadius: "0.1923rem",
  color: "var(--ink-soft)",
  _hover: { color: "var(--ink)" },
  _disabled: {
    color: "var(--ink-soft)",
    opacity: 0.5,
  },
}));
const dialogButtonClass = cx(
  "dialog-compact-button",
  css({
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    borderRadius: "0.375rem",
    border: "1px solid var(--border)",
    paddingInline: "0.75rem",
    paddingBlock: "0.375rem",
    fontSize: "0.75rem",
    _hover: { backgroundColor: "var(--muted)" },
  }),
);
const messageActionButtonClass = cx(
  srInteractiveClass,
  iconButtonClass,
  css({ width: "1.5rem", height: "1.5rem" }),
);

/**
 * Renders nothing visible beyond a small confirmation; its job is to push the
 * model's grade payload into QuizGradesContext when the grade tag mounts. The
 * `grade_quiz` tool has already saved these grades to the learner's record.
 */
function QuizGradeApplier({ payload }: { payload: QuizGradePayload }) {
  const { applyGrades } = useContext(QuizGradesContext);
  useEffect(() => {
    if (payload.resultId && payload.grades.length > 0) {
      applyGrades(payload.resultId, payload.grades);
    }
  }, [payload, applyGrades]);
  return (
    <p
      className={css({
        marginBlock: "0.25rem",
        fontSize: "0.75rem",
        fontStyle: "italic",
        color: "var(--muted-foreground)",
      })}
    >
      Reviewed your open-ended answers above.
    </p>
  );
}

const ERROR_TEXT_PREFIX = "\x00__KEATING_ERROR__\x00";


const PREFILL_STATUS_LINES = [
  "Reading the board before answering…",
  "Finding the bridge from what you know…",
  "Sketching the lesson path…",
  "Checking the example that will do the most work…",
  "Setting up the next question…",
];

const TEXT_ATTACHMENT_ACCEPT = [
  "text/*",
  "application/json",
  "application/xml",
  "application/javascript",
  "application/typescript",
  "application/x-javascript",
  ".txt",
  ".md",
  ".markdown",
  ".csv",
  ".json",
  ".xml",
  ".html",
  ".css",
  ".js",
  ".jsx",
  ".ts",
  ".tsx",
  ".py",
  ".rb",
  ".go",
  ".rs",
  ".java",
  ".c",
  ".cpp",
  ".h",
  ".hpp",
  ".toml",
  ".yaml",
  ".yml",
].join(",");

const PDF_ATTACHMENT_ACCEPT = "application/pdf,.pdf";
const DOCUMENT_ATTACHMENT_ACCEPT = `${PDF_ATTACHMENT_ACCEPT},${TEXT_ATTACHMENT_ACCEPT}`;

function readFileAsText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () =>
      reject(reader.error ?? new Error(`Could not read ${file.name}`));
    reader.readAsText(file);
  });
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () =>
      reject(reader.error ?? new Error(`Could not read ${file.name}`));
    reader.readAsDataURL(file);
  });
}

function attachmentMatchesAccept(file: File, accept: string): boolean {
  if (accept === "*") return true;
  const extension = file.name.includes(".")
    ? `.${file.name.split(".").pop()!.toLowerCase()}`
    : "";
  const mime = file.type.toLowerCase();

  return accept.split(",").some((entry) => {
    const rule = entry.trim().toLowerCase();
    if (!rule) return false;
    if (rule.startsWith(".") && extension === rule) return true;
    if (rule.endsWith("/*")) return mime.startsWith(`${rule.slice(0, -2)}/`);
    return mime === rule;
  });
}

function fileIsPdf(file: File): boolean {
  return attachmentMatchesAccept(file, PDF_ATTACHMENT_ACCEPT);
}

function attachmentContentType(file: File): string {
  if (fileIsPdf(file)) return "application/pdf";
  return file.type;
}

const pendingPdfPreviews = new WeakMap<File, { controller: AbortController; image?: string }>();

// The reader pulls in the PDF painter and the Markdown renderer; load it when a learner opens a document.
const DocumentReader = lazy(() => import("./documents/DocumentReader").then((module) => ({ default: module.DocumentReader })));

/**
 * A PDF's text, its first page as a picture, and the id it is stored under.
 * Scanned pages are read on this device. If that reader cannot run here, the
 * file's text layer alone is used, as before.
 */
async function readPdf(id: string, file: File, signal?: AbortSignal): Promise<{ text: string; document?: string }> {
  if (typeof window === "undefined" || typeof window.Worker !== "function") return readPdfAttachment(file, { signal });
  try {
    signal?.throwIfAborted();
    const read = await readAttachment(id, file);
    signal?.throwIfAborted();
    return { text: read.text, document: read.saved ? read.id : undefined };
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    signal?.throwIfAborted();
    return await readPdfAttachment(file, { signal });
  } finally {
    if (!signal?.aborted) forgetAttachmentRead(id);
  }
}

export const keatingAttachmentAdapter: AttachmentAdapter = {
  accept: `image/*,audio/*,.wav,.mp3,.m4a,.webm,${DOCUMENT_ATTACHMENT_ACCEPT}`,
  async add({ file }) {
    const id = crypto.randomUUID();
    if (fileIsPdf(file)) {
      if (typeof window !== "undefined" && typeof window.Worker === "function") void readAttachment(id, file).catch(() => {});
      pendingPdfPreviews.get(file)?.controller.abort();
      const pending: { controller: AbortController; image?: string } = { controller: new AbortController() };
      pendingPdfPreviews.set(file, pending);
      void readPdfPreview(file, { signal: pending.controller.signal }).then(image => { pending.image = image; });
    }
    return {
      id,
      type: file.type.startsWith("image/") ? "image" : "document",
      name: file.name,
      contentType: attachmentContentType(file),
      file,
      status: { type: "requires-action", reason: "composer-send" },
    };
  },
  async send(attachment, options) {
    const file = attachment.file;
    if (file.type.startsWith("audio/") || /\.(wav|mp3|m4a|webm|ogg|flac)$/i.test(file.name)) {
      const audio = await prepareAudioAttachment(file);
      return {...attachment, type: "file", status: {type: "complete"},
        content: [{type: "file", filename: audio.name, mimeType: audio.type,
          data: await readFileAsDataUrl(audio)}]};
    }
    if (file.type.startsWith("image/")) {
      return {
        ...attachment,
        type: "image",
        status: { type: "complete" },
        content: [
          {
            type: "image",
            image: await readFileAsDataUrl(file),
            filename: file.name,
          },
        ],
      };
    }

    if (fileIsPdf(file)) {
      const pending = pendingPdfPreviews.get(file);
      const selectionSignal = pending?.controller.signal;
      const signal = options?.signal && selectionSignal
        ? AbortSignal.any([options.signal, selectionSignal])
        : options?.signal ?? selectionSignal;
      const cancelRead = () => forgetAttachmentRead(attachment.id);
      signal?.addEventListener("abort", cancelRead, { once: true });
      try {
        const pdf = await readPdf(attachment.id, file, signal);
        return {
          ...attachment,
          type: "document",
          contentType: "application/pdf",
          status: { type: "complete" },
          content: [
            // The page picture and the stored document's id are display-only: providers read `text` and nothing else.
            {
              type: "text",
              text: pdf.text,
              ...(pending?.image ? { [ATTACHMENT_PREVIEW_FIELD]: pending.image } : {}),
              ...(pdf.document ? { [ATTACHMENT_DOCUMENT_FIELD]: pdf.document } : {}),
            },
          ],
        };
      } finally {
        signal?.removeEventListener("abort", cancelRead);
        // Escape keeps the selection in the composer. A later Send can
        // reuse its preview while the cancelled text read unwinds.
        if (!options?.signal?.aborted && pendingPdfPreviews.get(file) === pending) {
          pending?.controller.abort();
          pendingPdfPreviews.delete(file);
        }
      }
    }

    if (!attachmentMatchesAccept(file, TEXT_ATTACHMENT_ACCEPT)) {
      throw new Error(
        `${file.name} is not a readable text, PDF, or image attachment.`,
      );
    }

    return {
      ...attachment,
      type: "document",
      status: { type: "complete" },
      content: [
        {
          type: "text",
          text: attachmentText(file.name, file.type || "text/plain", await readFileAsText(file)),
        },
      ],
    };
  },
  async remove(attachment) {
    if (attachment.file) {
      pendingPdfPreviews.get(attachment.file)?.controller.abort();
      pendingPdfPreviews.delete(attachment.file);
    }
    // Files are only read locally in the browser; stop a read that is still under way.
    forgetAttachmentRead(attachment.id);
  },
};

interface AssistantChatPanelProps {
  reader?: ReaderPanel;
  teachingAdjustment?: TeachingAdjustmentController | null;
  className?: string;
  speechEnabled?: boolean;
  studyGames?: boolean;
  responseComparison?: ReactNode;
  initialPrompts?: readonly StarterPrompt[];
  emptyStateTitle?: string;
  emptyStateDescription?: string;
  /** Text dropped into the composer once, e.g. a request handed over from a course. */
  pendingPrompt?: string;
}

/**
 * Fills the composer with a request handed over from elsewhere in Keating.
 * Never overwrites what the learner has already typed, and never sends.
 */
function ComposerPrefill({ text }: { text?: string }) {
  const composer = useAui().composer;
  const appliedRef = useRef<string | null>(null);
  const [offerExercise, setOfferExercise] = useState(false);
  useEffect(() => {
    const exercise = applyLandingDraft(composer);
    if (exercise !== "none") {
      setOfferExercise(exercise === "occupied");
      return;
    }
    if (!text || appliedRef.current === text) return;
    appliedRef.current = text;
    if (composer.getState().text.trim()) return;
    composer.setText(text);
  }, [composer, text]);
  return offerExercise ? <div><Chip as="button" type="button" onClick={() => {
    applyLandingDraft(composer, "append");
    setOfferExercise(false);
  }}>Add my exercise</Chip></div> : null;
}

const OpenUISessionScopeContext = createContext<string | undefined>(undefined);

function SnippetDiscussionProvider({ children }: { children: ReactNode }) {
  const composer = useAui().composer;
  const addToDraft = useCallback((request: string) => {
    const draft = composer.getState().text;
    if (!draft.endsWith(request)) composer.setText(draft.trim() ? draft + "\n\n" + request : request);
  }, [composer]);
  return <SnippetDiscussionContext.Provider value={addToDraft}>{children}</SnippetDiscussionContext.Provider>;
}

function StreamingTextPart({
  text,
  status,
  showRawErrors,
}: {
  text: string;
  status?: { type: string; reason?: string; error?: string };
  showRawErrors?: boolean;
}) {
  const posthog = usePostHog();
  const rowId = useAuiState(({ message }) => message.id);
  const lessonMessageId = useAuiState(({ message }) => message.metadata.custom?.keatingLessonMessageId);
  const messageId = typeof lessonMessageId === "string" ? lessonMessageId : rowId;
  const presentation = useAuiState(({ message }) => message.metadata.custom?.keatingLiteralAttachmentText === true
    ? "literal-learner-text" : message.role);
  const literalAttachmentText = presentation === "literal-learner-text";
  const messageRole = literalAttachmentText ? "user" : presentation;
  // An individual text part may be complete even if the learner stopped the reply.
  const replyComplete = useAuiState(({ message }) => message.role === "assistant" && message.status?.type === "complete");
  const messageCreatedAt = useAuiState(({ message }) => message.createdAt);
  const writtenAt = useMessageTimestamp();
	const sessionId = useContext(OpenUISessionScopeContext);
  const documentScope = useMemo(() => sessionId ? { sessionId, messageId, formerMessageIds: [rowId] } : messageId, [messageId, rowId, sessionId]);
  const developerMode = useContext(DeveloperChatDetails);
  const handledFailure = useAuiState(({ message }) => Boolean(message.metadata.custom?.keatingLlmFailure || (message.status?.type === "incomplete" && message.metadata.custom?.keatingRetryable)));
  // The learner turn this reply answers, only when the reply is one text part
  // with nothing else beside it. Used solely to order a requested simulation.
  const answeredLearnerRequest = useAuiState(({ thread, message }) => {
    if (message.role !== "assistant" || message.content.length !== 1 || message.content[0]?.type !== "text") return undefined;
    const learner = thread.messages[message.index - 1];
    if (learner?.role !== "user" || !learner.content.every(part => part.type === "text")) return undefined;
    return learner.content.map(part => part.type === "text" ? part.text : "").join("\n\n");
  });
  const isMarkedError = text.startsWith(ERROR_TEXT_PREFIX);
  // Only turns completed while this view is open link to the current plan
  // focus; reopened history must not be linked to today's focus.
  const liveTurnRef = useRef(
    status?.type === "running" ||
      (messageCreatedAt ? Date.now() - messageCreatedAt.getTime() < LIVE_PRESENTATION_WINDOW_MS : false),
  );
  if (status?.type === "running") liveTurnRef.current = true;
  const displayText = isMarkedError
    ? text.slice(ERROR_TEXT_PREFIX.length)
    : text;
  const [visibleText, setVisibleText] = useState(displayText);
  const visibleLengthRef = useRef(displayText.length);
  const previousTextRef = useRef(displayText);
  const capturedErrorRef = useRef<string | null>(null);

  useEffect(() => {
    const isGrowing = displayText.startsWith(previousTextRef.current);
    const shouldAnimate =
      status?.type === "running" &&
      displayText.length > visibleLengthRef.current &&
      isGrowing;

    previousTextRef.current = displayText;

    if (!shouldAnimate) {
      visibleLengthRef.current = displayText.length;
      setVisibleText(displayText);
      return;
    }

    let cancelled = false;
    const tick = () => {
      if (cancelled) return;
      visibleLengthRef.current = Math.min(
        displayText.length,
        visibleLengthRef.current + 3,
      );
      setVisibleText(displayText.slice(0, visibleLengthRef.current));
      if (visibleLengthRef.current < displayText.length) {
        window.setTimeout(tick, 18);
      }
    };
    tick();

    return () => {
      cancelled = true;
    };
  }, [status?.type, displayText]);

  useEffect(() => {
    if (!isMarkedError || status?.type === "running") return;
    const capturedKey = displayText.slice(0, 2048);
    if (
      capturedErrorRef.current === capturedKey ||
      capturedApiErrorKeys.has(capturedKey)
    )
      return;
    capturedErrorRef.current = capturedKey;
    capturedApiErrorKeys.add(capturedKey);
    if (capturedApiErrorKeys.size > MAX_CAPTURED_API_ERROR_KEYS) {
      const oldest = capturedApiErrorKeys.values().next().value;
      if (oldest) capturedApiErrorKeys.delete(oldest);
    }
    const classified = classifyError(displayText);
    posthog.capture("api_error", {
      error_type: classified.category,
      status_code: classified.statusCode,
    });
  }, [displayText, isMarkedError, posthog, status?.type]);

  useEffect(() => {
    if (!sessionId || isMarkedError || status?.type === "running" || !liveTurnRef.current) return;
    liveTurnRef.current = false;
    // A withheld turn presented nothing the learner can act on.
    if (parseReviewNotice(displayText)?.kind === "withheld") return;
    const deliveredText = stripReviewNotice(displayText);
    const presentationText = stripArtifactLinks(splitSearchSources(deliveredText).text);
    if (messageCreatedAt) {
      recordWebActivityPresentation(deliveredText, { sessionId, messageId }, messageCreatedAt.getTime(), presentationText);
    }
    void recordAssistantPresentations(
      quizGradeStorage,
      presentationText,
      { sessionId, messageId },
    ).catch((error) => console.warn("[keating] could not record OpenUI presentations", error));
  }, [displayText, isMarkedError, messageCreatedAt, messageId, sessionId, status?.type]);

  if (isMarkedError) {
    if (!developerMode && handledFailure) return null;
    const classified = classifyError(visibleText);
    return (
      <ErrorBadge
        classified={classified}
        rawMessage={visibleText}
        showRaw={!!showRawErrors}
      />
    );
  }

  if (messageRole === "user" && visibleText.includes("<!-- keating-quotes")) {
    return <LearnerQuotedText text={visibleText} />;
  }

  if (literalAttachmentText) return <span>{visibleText}</span>;

  const learnerResponse = parseLearnerResponse(visibleText);
  if (learnerResponse) {
    return <LearnerResponseReview response={learnerResponse} />;
  }

  const notice = parseReviewNotice(visibleText);
  const diagnosticPart = messageRole === "assistant"
    ? status?.type !== "running" && visibleText === displayText ? "ready" : "pending"
    : undefined;
  if (notice?.kind === "withheld") {
    return (
      <div data-openui-diagnostic-part={diagnosticPart} className="turn-failure" data-chat-recovery="">
        <ReviewNoticeCard kind="withheld" reason={withheldSummary(notice.text)} />
        {messageRole === "assistant" && <WithheldReplyRecovery />}
      </div>
    );
  }
  const searchContent = splitSearchSources(notice ? notice.text : visibleText);
  const reply = (
    <>
    <MarkdownText
      text={searchContent.text}
      diagnosticPart={diagnosticPart}
      autoRepair={replyComplete && diagnosticPart === "ready"}
		documentScope={documentScope}
      isRunning={status?.type === "running"}
      learnerRequest={diagnosticPart === "ready" && !notice ? answeredLearnerRequest : undefined}
      writtenAt={writtenAt}
    />
    {searchContent.sites.length > 0 && <WebSearchCitations sites={searchContent.sites} />}
    </>
  );
  return notice ? <ReviewNoticeCard kind="unverified">{reply}</ReviewNoticeCard> : reply;
}

const artifactLinkPattern = /\[artifact:\/\/([^/]+)\/([^\]]+)\]/g;

function stripArtifactLinks(text: string): string {
  return text.replace(artifactLinkPattern, "").trim();
}

function ErrorBadge({
  classified,
  rawMessage,
  showRaw,
}: {
  classified: ClassifiedError;
  rawMessage: string;
  showRaw: boolean;
}) {
  const developerMode = useContext(DeveloperChatDetails);
  if (!developerMode) return <p role="alert">This request could not finish. Please try again.</p>;
  return (
    <div className={css({ display: "grid", gap: "0.375rem" })}>
      <div
        className={css({
          display: "flex",
          alignItems: "center",
          gap: "0.375rem",
          fontWeight: 500,
        })}
      >
        <KeatingGlyph name={classified.icon} size={13} />
        <span>{classified.title}</span>
        {classified.statusCode && (
          <span
            className={css({
              borderRadius: "0.25rem",
              backgroundColor:
                "color-mix(in srgb, var(--background) 70%, transparent)",
              paddingInline: "0.375rem",
              paddingBlock: "0.125rem",
              fontFamily: "var(--mono-body)",
              fontSize: "10px",
            })}
          >
            {classified.statusCode}
          </span>
        )}
      </div>
      <p className={mutedTextClass}>{classified.description}</p>
      <p className={css({ fontSize: "0.75rem", color: "var(--foreground)" })}>
        <span className={css({ fontWeight: 600 })}>Recovery: </span>
        {classified.recovery}
      </p>
      {showRaw && (
        <details className={css({ marginTop: "0.5rem" })}>
          <summary
            className={css({
              display: "flex",
              cursor: "pointer",
              listStyle: "none",
              alignItems: "center",
              gap: "0.25rem",
              color: "var(--muted-foreground)",
              _hover: { color: "var(--foreground)" },
            })}
          >
            <KeatingGlyph name="chevr" size={13} />
            Raw details
          </summary>
          <pre
            className={css({
              marginTop: "0.5rem",
              maxHeight: "11rem",
              overflow: "auto",
              whiteSpace: "pre-wrap",
              fontSize: "11px",
              color: "var(--muted-foreground)",
            })}
          >
            {rawMessage}
          </pre>
        </details>
      )}
    </div>
  );
}

function ImagePart({ image, filename }: { image: string; filename?: string }) {
  return (
    <figure
      className={css({
        marginBlock: "0.5rem",
        overflow: "hidden",
        borderRadius: "0.375rem",
        border: "1px solid var(--border)",
        backgroundColor:
          "color-mix(in srgb, var(--background) 60%, transparent)",
      })}
    >
      <img
        src={image}
        alt={filename ?? "Attached image"}
        className={css({
          maxHeight: "20rem",
          width: "100%",
          objectFit: "contain",
        })}
      />
      {filename ? (
        <figcaption
          className={css({
            borderTop: "1px solid var(--border)",
            paddingInline: "0.5rem",
            paddingBlock: "0.25rem",
            fontSize: "11px",
            color: "var(--muted-foreground)",
          })}
        >
          {filename}
        </figcaption>
      ) : null}
    </figure>
  );
}

/**
 * A file the learner attached: its first page when one was drawn, then its name and kind. A flat row, not a card.
 * A document stored on this device opens in the reader when the row is pressed.
 */
function AttachedFileRow({ name, detail, preview, documentId }: { name: string; detail: string; preview?: string; documentId?: string }) {
  const [open, setOpen] = useState(false);
  const rowClass = css({ marginBlock: "0.5rem", display: "flex", maxWidth: "100%", alignItems: "center", gap: "0.625rem" });
  const content = <AttachedFileContent name={name} detail={documentId ? `${detail} · open to read` : detail} preview={preview} />;
  if (!documentId) return <div data-attached-file="" className={rowClass}>{content}</div>;
  return (
    <>
      <button type="button" data-attached-file="" aria-label={`Open ${name}`} onClick={() => setOpen(true)}
        className={cx(rowClass, css({ padding: 0, border: 0, background: "none", color: "inherit", font: "inherit", textAlign: "left", cursor: "pointer", borderRadius: "0.25rem",
          _hover: { "& [data-attached-name]": { textDecoration: "underline" } }, _focusVisible: { outline: "2px solid var(--green-deep)", outlineOffset: "3px" } }))}>
        {content}
      </button>
      {open ? <Suspense fallback={null}><DocumentReader documentId={documentId} onClose={() => setOpen(false)} /></Suspense> : null}
    </>
  );
}

function AttachedFileContent({ name, detail, preview }: { name: string; detail: string; preview?: string }) {
  return (
    <>
      {preview ? (
        <img src={preview} alt={`First page of ${name}`} loading="lazy" decoding="async"
          className={css({ flexShrink: 0, width: "3.25rem", height: "auto", maxHeight: "4.5rem", objectFit: "cover", objectPosition: "top",
            borderRadius: "0.1875rem", boxShadow: "0 0 0 1px color-mix(in srgb, var(--foreground) 14%, transparent)", background: "#fff" })} />
      ) : (
        <KeatingGlyph name="clip" size={14} className={css({ flexShrink: 0, color: "var(--muted-foreground)" })} />
      )}
      <span className={css({ display: "grid", minWidth: 0, lineHeight: 1.35 })}>
        <span data-attached-name="" className={css({ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontWeight: 500 })}>{name}</span>
        <span className={css({ fontSize: "0.75rem", color: "var(--muted-foreground)" })}>{detail}</span>
      </span>
    </>
  );
}

function FilePart({
  filename,
  mimeType,
  data,
}: {
  filename?: string;
  mimeType?: string;
  data?: string;
}) {
  if (mimeType?.startsWith("audio/") && data) {
    const src = data.startsWith("data:audio/") || data.startsWith("blob:") ? data : `data:${mimeType};base64,${data}`;
    return <figure className={css({marginBlock: "0.5rem", maxWidth: "100%"})}>
      <audio controls preload="metadata" src={src} aria-label={filename || "Audio message"} style={{maxWidth: "100%", width: 300}} />
      <figcaption className={css({fontSize: "0.75rem", color: "var(--muted-foreground)"})}>{filename || "Audio message"}</figcaption>
    </figure>;
  }
  const card = attachmentCardOf(mimeType);
  if (card) return <div>
    <AttachedFileRow name={filename ?? "attachment"} detail={card.detail} documentId={card.document} preview={data?.startsWith("data:image/") ? data : undefined} />
    {card.warning && <div role="note" className={css({ fontSize: "0.75rem", color: "var(--muted-foreground)" })}>{card.warning}</div>}
  </div>;
  return (
    <div
      className={css({
        marginBlock: "0.5rem",
        display: "inline-flex",
        maxWidth: "100%",
        alignItems: "center",
        gap: "0.5rem",
        borderRadius: "0.375rem",
        border: "1px solid var(--border)",
        backgroundColor:
          "color-mix(in srgb, var(--background) 60%, transparent)",
        paddingInline: "0.5rem",
        paddingBlock: "0.25rem",
        fontSize: "0.75rem",
      })}
    >
      <KeatingGlyph name="clip"
        size={13}
        className={css({ flexShrink: 0, color: "var(--muted-foreground)" })}
      />
      <span
        className={css({
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
        })}
      >
        {filename ?? "attachment"}
      </span>
      {mimeType ? (
        <span
          className={css({ flexShrink: 0, color: "var(--muted-foreground)" })}
        >
          {mimeType}
        </span>
      ) : null}
    </div>
  );
}

function ComposerAttachmentChip({
  attachment,
}: {
  attachment: Attachment;
}) {
  const isImage = attachment.type === "image";
  const status = attachment.status;
  const error = status.type === "incomplete" && status.reason === "error"
    ? status.message || "This file could not be attached. Remove it or choose another file." : null;
  // A PDF is read as soon as it is attached; say how far that has got.
  const read = useSyncExternalStore(subscribeAttachmentReads, () => attachmentReadOf(attachment.id ?? ""), () => attachmentReadOf(""));
  const reading = read.error
    ? "could not be read"
    : read.progress
      ? `${progressLabel(read.progress)}…`
      : read.done
        ? read.pendingPages ? `${read.pendingPages} scanned ${read.pendingPages === 1 ? "page" : "pages"} unread`
          : read.scannedPages ? `read, ${read.scannedPages} from scans` : "read"
        : "";
  const chip = (
    <div
      data-reading={read.progress ? "" : undefined}
      className={css({
        display: "inline-flex",
        maxWidth: reading ? "22rem" : "12rem",
        alignItems: "center",
        gap: "0.375rem",
        borderRadius: "0.375rem",
        border: "1px solid var(--border)",
        backgroundColor: "color-mix(in srgb, var(--muted) 40%, transparent)",
        paddingInline: "0.5rem",
        paddingBlock: "0.25rem",
        fontSize: "0.75rem",
        color: "var(--foreground)",
      })}
    >
      <KeatingGlyph name="clip"
        size={12}
        className={css({ flexShrink: 0, color: "var(--muted-foreground)" })}
      />
      <span
        className={css({
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
        })}
      >
        {attachment.name}
      </span>
      {isImage ? (
        <span
          className={css({ flexShrink: 0, color: "var(--muted-foreground)" })}
        >
          image
        </span>
      ) : null}
      {reading ? (
        <span role="status" title={read.error} className={css({ flexShrink: 0, color: read.error ? "var(--destructive)" : "var(--muted-foreground)" })}>
          {reading}
        </span>
      ) : null}
      <AttachmentPrimitive.Remove
        className={cx(
          iconButtonClass,
          css({
            marginLeft: "0.125rem",
            width: "1.25rem",
            height: "1.25rem",
            flexShrink: 0,
          }),
        )}
        aria-label={`Remove ${attachment.name}`}
        title="Remove attachment"
      >
        <KeatingGlyph name="x" size={12} />
      </AttachmentPrimitive.Remove>
    </div>
  );
  if (read.pendingPages && attachment.file && !hasOcrConsent()) return <>
    {chip}
    <OcrConsent onEnable={() => { if (attachment.file) void readAttachment(attachment.id, attachment.file).catch(() => {}); }} />
  </>;
  return error ? <>
    {chip}
    <p role="alert" className={css({ color: "var(--destructive)", fontSize: "0.75rem", overflowWrap: "anywhere" })}>{error}</p>
  </> : chip;
}

type AuthErrorEntry = { provider: string; error: string };

function authErrorFromAgentMessage(
  msg: any,
  fallbackProvider?: string,
): AuthErrorEntry | null {
  if (msg.role !== "assistant" || msg.stopReason !== "error") return null;
  const errorText = msg.errorMessage ?? "";
  if (VOICE_ERROR_PATTERNS.test(errorText)) return null;
  if (classifyLlmError(errorText).category !== "auth") return null;
  const provider =
    msg.provider ??
    msg.model?.provider ??
    msg.model?.split?.("/", 2)?.[0] ??
    fallbackProvider ??
    "unknown";
  return { provider, error: errorText };
}

function ArtifactChips({ text }: { text: string }) {
  const matches = Array.from(text.matchAll(artifactLinkPattern));
  if (matches.length === 0) return null;
  return (
    <div
      className={css({
        marginBottom: "0.75rem",
        display: "flex",
        flexWrap: "wrap",
        gap: "0.5rem",
      })}
    >
      {matches.map((m, i) => {
        const type = m[1];
        const id = m[2];
        const label = type.replace(/-/g, " ");
        return (
          <button
            key={i}
            className={cx(
              srInteractiveClass,
              css({
                display: "inline-flex",
                alignItems: "center",
                gap: "0.25rem",
                borderRadius: "0.375rem",
                border:
                  "1px solid color-mix(in srgb, var(--primary) 40%, transparent)",
                backgroundColor:
                  "color-mix(in srgb, var(--primary) 10%, transparent)",
                paddingInline: "0.5rem",
                paddingBlock: "0.25rem",
                fontSize: "0.75rem",
                fontWeight: 500,
                color: "var(--primary)",
                _hover: {
                  backgroundColor:
                    "color-mix(in srgb, var(--primary) 20%, transparent)",
                },
              }),
            )}
            onClick={() =>
              window.dispatchEvent(
                new CustomEvent("keating:open-artifact", {
                  detail: { type, id },
                }),
              )
            }
            title={`View ${label}`}
          >
            <KeatingGlyph name="book" size={12} />
            <span className={css({ textTransform: "capitalize" })}>
              {label}
            </span>
          </button>
        );
      })}
    </div>
  );
}

const URL_IN_TEXT_PATTERN = /\bhttps?:\/\/[^\s<>"')\]]+/i;

function stripQuestionTags(text: string): string {
  return text.replace(questionTagPattern, "").trim();
}

function stripQuizTags(text: string): string {
  let result = text;
  for (const _match of text.matchAll(quizTagPattern)) {
    result = result.replace(_match[0], "");
  }
  return result.trim();
}

function stripGoalTags(text: string): string {
  return text.replace(goalTagPattern, "").trim();
}

function stripGeneratedImageTags(text: string): string {
  return text.replace(generatedImageTagPattern, "").trim();
}

function extractLatestTagPayload(
  text: string,
  pattern: RegExp,
  captureIndex = 1,
): string | null {
  pattern.lastIndex = 0;
  let latest: string | null = null;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const capture = match[captureIndex];
    if (typeof capture === "string") latest = capture;
    if (match[0] === "") pattern.lastIndex += 1;
  }
  pattern.lastIndex = 0;
  return latest;
}

function extractQuestionPayload(text: string): string | null {
  return extractLatestTagPayload(text, questionTagPattern);
}

function parseQuestionPayload(payload: string): QuestionFormData | null {
  try {
    const parsed = JSON.parse(payload);
    return normalizeQuestionForm(
      typeof parsed === "string" ? JSON.parse(parsed) : parsed,
    );
  } catch {
    return null;
  }
}

/** Scan messages backward and return the most recent unanswered question form. */
function extractActiveQuestion(
  messages: AgentMessage[],
): QuestionFormData | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i] as any;
    if (msg.role === "user") return null;
    if (msg.role !== "assistant") continue;
    if (!Array.isArray(msg.content)) continue;
    for (const part of msg.content) {
      if (part?.type === "text" && typeof part.text === "string") {
        const payload = extractQuestionPayload(part.text);
        if (payload) {
          const form = parseQuestionPayload(payload);
          if (form) return form;
        }
      }
      if (part?.type === "toolCall" && part.__toolResult !== undefined) {
        let toolText = "";
        if (typeof part.__toolResult === "string") {
          toolText = part.__toolResult;
        } else if (Array.isArray(part.__toolResult)) {
          toolText = part.__toolResult
            .map((p: any) =>
              p?.type === "text" && typeof p.text === "string" ? p.text : "",
            )
            .filter(Boolean)
            .join("\n");
        }
        if (toolText) {
          const payload = extractQuestionPayload(toolText);
          if (payload) {
            const form = parseQuestionPayload(payload);
            if (form) return form;
          }
        }
      }
    }
  }
  return null;
}

/** Scan messages backward and return the most recent un-submitted quiz payload. */
function extractActiveQuiz(messages: AgentMessage[]): Quiz | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i] as any;
    if (msg.role === "user") return null;
    if (msg.role !== "assistant") continue;
    if (!Array.isArray(msg.content)) continue;
    for (const part of msg.content) {
      if (part?.type === "text" && typeof part.text === "string") {
        const payload = extractLatestTagPayload(part.text, quizTagPattern);
        if (payload) {
          try {
            const parsed = JSON.parse(JSON.parse(payload)) as Quiz;
            if (parsed && parsed.questions?.length > 0) return parsed;
          } catch {
            // ignore unparseable
          }
        }
      }
      if (part?.type === "toolCall" && part.__toolResult !== undefined) {
        let toolText = "";
        if (typeof part.__toolResult === "string") {
          toolText = part.__toolResult;
        } else if (Array.isArray(part.__toolResult)) {
          toolText = part.__toolResult
            .map((p: any) =>
              p?.type === "text" && typeof p.text === "string" ? p.text : "",
            )
            .filter(Boolean)
            .join("\n");
        }
        if (toolText) {
          const payload = extractLatestTagPayload(toolText, quizTagPattern);
          if (payload) {
            try {
              const parsed = JSON.parse(JSON.parse(payload)) as Quiz;
              if (parsed && parsed.questions?.length > 0) return parsed;
            } catch {
              // ignore unparseable
            }
          }
        }
      }
    }
  }
  return null;
}

/**
 * Render a single interactive segment (quiz/scene/question/goal) to its live
 * component. Returns null for plain-text segments and for unparseable payloads.
 * Shared by MarkdownText (assistant text) and ToolPart (tool results) so the
 * cards render no matter which message channel carries the tag.
 */
function renderInteractiveSegment(
  seg: ReturnType<typeof parseInteractiveSegments>[number],
  key: Key,
): ReactNode | null {
  if (seg.type === "quiz") {
    try {
      const parsed = JSON.parse(JSON.parse(seg.json)) as Quiz;
      return (
        <QuizRenderer
          key={key}
          quiz={parsed}
          onSubmit={(result) => {
            window.dispatchEvent(
              new CustomEvent("keating:quiz-submitted", {
                detail: quizSubmittedDetail(parsed, result),
              }),
            );
          }}
        />
      );
    } catch {
      return null;
    }
  }
  if (seg.type === "quiz-result") {
    try {
      const data = JSON.parse(JSON.parse(seg.json)) as {
        id: string;
        timestamp: number;
        quiz: Quiz;
        result: QuizResult;
      };
      return (
        <QuizResultCard key={key} data={data} />
      );
    } catch {
      return null;
    }
  }
  if (seg.type === "quiz-grade") {
    try {
      const payload = JSON.parse(JSON.parse(seg.json)) as QuizGradePayload;
      return <QuizGradeApplier key={key} payload={payload} />;
    } catch {
      return null;
    }
  }
  if (seg.type === "scene") {
    return <SceneRenderer key={key} storyboard={seg.markdown} />;
  }
  if (seg.type === "question") {
    try {
      const form = normalizeQuestionForm(JSON.parse(JSON.parse(seg.json)));
      if (!form) return null;
      return (
        <QuestionRenderer
          key={key}
          data={form}
          onSubmit={(answers) => {
            window.dispatchEvent(
              new CustomEvent("keating:question-answered", {
                detail: { answers, topic: form.topic },
              }),
            );
          }}
        />
      );
    } catch {
      return null;
    }
  }
  if (seg.type === "goal") {
    try {
      const goal = normalizeGoal(JSON.parse(JSON.parse(seg.json)));
      if (!goal) return null;
      return <GoalRenderer key={key} goal={goal} />;
    } catch {
      return null;
    }
  }
  if (seg.type === "plan-revision") {
    try {
      const proposal = JSON.parse(JSON.parse(seg.json)) as PlanRevisionProposal;
      if (!proposal?.id || !proposal.change) return null;
      return <PlanRevisionCard key={key} proposal={proposal} />;
    } catch {
      return null;
    }
  }
  if (seg.type === "image") {
    return <GeneratedImageCard key={key} payload={seg.json} />;
  }
  if (seg.type === "animation") {
    try {
      const payloadStr = JSON.parse(seg.json) as string;
      const parsed = parseAnimationPayload(payloadStr);
      if (!parsed) return null;
      return <AnimatedScene key={key} payload={parsed} />;
    } catch {
      return null;
    }
  }
  if (seg.type === "code-explainer") {
    try {
      return <CodeExplainerCard key={key} source={JSON.parse(seg.json) as string} />;
    } catch {
      return null;
    }
  }
  if (seg.type === "interactive") {
    try {
      return <TutorInteractivePage key={key} payloadText={JSON.parse(seg.json) as string} />;
    } catch {
      return null;
    }
  }
  if (seg.type === "deck") {
    try {
      const payloadStr = JSON.parse(seg.json) as string;
      const parsed = JSON.parse(payloadStr) as FlashcardDeck;
      if (!parsed || !Array.isArray(parsed.cards)) return null;
      const restrictToCardIds = Array.isArray(
        (parsed as FlashcardDeck & { restrictToCardIds?: string[] })
          .restrictToCardIds,
      )
        ? ((parsed as FlashcardDeck & { restrictToCardIds?: string[] })
            .restrictToCardIds ?? [])
        : undefined;
      return (
        <FlashcardRenderer
          key={key}
          deck={parsed}
          {...(restrictToCardIds ? { restrictToCardIds } : {})}
          onReview={(result) => {
            window.dispatchEvent(
              new CustomEvent("keating:card-reviewed", {
                detail: {
                  deckId: parsed.id,
                  cardId: result.cardId,
                  rating: result.rating,
                },
              }),
            );
          }}
        />
      );
    } catch {
      return null;
    }
  }
  return null;
}

/** Extract only the interactive cards from a block of text (e.g. a tool result). */
function extractInteractiveCards(text: string): ReactNode[] {
  const cards: ReactNode[] = [];
  parseInteractiveSegments(text).forEach((seg, i) => {
    if (seg.type === "question" || seg.type === "quiz") return;
    const card = renderInteractiveSegment(seg, `card-${i}`);
    if (card !== null) cards.push(card);
  });
  return cards;
}

function CopyButton({
  text,
  label = "Copy",
  className = "",
  variant = "outline",
}: {
  text: string;
  label?: string;
  className?: string;
  /** "outline" = bordered chip; "ghost" = borderless, matches message action-row buttons. */
  variant?: "outline" | "ghost";
}) {
  const [copied, setCopied] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const glyph = button.current?.querySelector("svg");
    if (copied && glyph) playGlyph(glyph);
  }, [copied]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    } catch (error) {
      console.warn("Copy failed:", error);
    }
  };

  const base =
    variant === "ghost"
      ? css({ width: "1.5rem", height: "1.5rem", borderRadius: "0.25rem" })
      : css({
          width: "1.75rem",
          height: "1.75rem",
          borderRadius: "0.375rem",
          border: "1px solid var(--border)",
          backgroundColor:
            "color-mix(in srgb, var(--background) 85%, transparent)",
        });

  return (
    <button
      type="button"
      ref={button}
      onClick={copy}
      data-copy-on-hover
      className={cx(srInteractiveClass, iconButtonClass, base, className)}
      aria-label={copied ? "Copied" : label}
      title={copied ? "Copied" : label}
    >
      <KeatingGlyph name={copied ? "check" : "copy"} size={13} />
    </button>
  );
}

function copyTextFromReactNode(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(copyTextFromReactNode).join("");
  if (node && typeof node === "object" && "props" in node) {
    return copyTextFromReactNode(
      (node as { props?: { children?: ReactNode } }).props?.children,
    );
  }
  return "";
}

function GeneratedImageCard({ payload }: { payload: string }) {
  let data: {
    title?: string;
    alt?: string;
    svg?: string;
    dataUrl?: string;
    mimeType?: string;
    model?: string;
    prompt?: string;
  } | null = null;
  try {
    const parsed = JSON.parse(payload);
    data = typeof parsed === "string" ? JSON.parse(parsed) : parsed;
  } catch {
    data = null;
  }

  if (!data?.svg && !data?.dataUrl) return null;

  const src =
    data.dataUrl ??
    `data:image/svg+xml;charset=utf-8,${encodeURIComponent(data.svg ?? "")}`;
  const copyText = data.svg ?? data.dataUrl ?? "";
  const title = data.title ?? "Generated learning image";

  // Image-first: no frame around the picture and no header bar above it. The
  // caption sits under the image as quiet metadata, and the copy control only
  // appears on hover/focus so it never competes with the visual.
  return (
    <figure
      className={css({
        marginBlock: "1.25rem",
        display: "grid",
        gap: "0.625rem",
      })}
    >
      <a
        href={src}
        target="_blank"
        rel="noreferrer"
        title="Open full size"
        className={css({
          display: "block",
          overflow: "hidden",
          borderRadius: "0.75rem",
          backgroundColor: "color-mix(in srgb, var(--muted) 30%, transparent)",
          _hover: { "& img": { transform: "scale(1.01)" } },
        })}
      >
        <img
          src={src}
          alt={data.alt ?? title}
          loading="lazy"
          className={css({
            display: "block",
            width: "100%",
            transition: "transform 200ms ease-out",
          })}
        />
      </a>
      <div
        className={css({
          display: "flex",
          alignItems: "baseline",
          justifyContent: "space-between",
          gap: "0.75rem",
          _hover: { "& [data-image-copy]": { opacity: 1 } },
        })}
      >
        <figcaption
          className={css({
            minWidth: 0,
            fontSize: "0.75rem",
            color: "var(--muted-foreground)",
          })}
        >
          <span className={css({ color: "var(--foreground)" })}>{title}</span>
          {data.model && (
            <span
              className={cx(
                "font-terminal",
                css({ marginLeft: "0.5rem", fontSize: "0.6875rem" }),
              )}
            >
              {data.model}
            </span>
          )}
        </figcaption>
        <span
          data-image-copy
          className={css({
            flexShrink: 0,
            opacity: 0,
            transition: "opacity 150ms",
            _focusWithin: { opacity: 1 },
          })}
        >
          <CopyButton
            text={copyText}
            label={data.svg ? "Copy SVG" : "Copy image"}
            variant="ghost"
          />
        </span>
      </div>
    </figure>
  );
}

/**
 * Live preview while `animate` is running. The animation is authored as a tool
 * argument, so the HTML arrives token by token and can be rendered as it grows.
 * The partial document has unclosed tags and no timeline script yet — browsers
 * render it fine, and it reads as the scene assembling itself.
 */
function StreamingAnimationPreview() {
  const [frame, setFrame] = useState<{ html: string; topic?: string } | null>(
    null,
  );

  useEffect(() => {
    const onProgress = (event: Event) => {
      const detail = (event as CustomEvent<AnimationProgressDetail>).detail;
      if (!detail) return;
      if (detail.status === "done") {
        setFrame(null);
        return;
      }
      setFrame({ html: detail.html, topic: detail.topic });
    };
    window.addEventListener(ANIMATION_PROGRESS_EVENT, onProgress);
    return () =>
      window.removeEventListener(ANIMATION_PROGRESS_EVENT, onProgress);
  }, []);

  if (!frame) return null;

  return (
    <div
      className={css({ marginTop: "0.75rem", display: "grid", gap: "0.5rem" })}
    >
      <iframe
        title={`${frame.topic ?? "Animation"} — building`}
        srcDoc={frame.html}
        sandbox=""
        className={css({
          display: "block",
          aspectRatio: "16 / 9",
          width: "100%",
          borderRadius: "0.75rem",
          border: "none",
          background: "black",
        })}
      />
      <div
        className={css({
          display: "flex",
          alignItems: "center",
          gap: "0.5rem",
          fontSize: "0.75rem",
          color: "var(--muted-foreground)",
        })}
      >
        <Spinner size={12} />
        <span>Building animation{frame.topic ? ` · ${frame.topic}` : ""}</span>
      </div>
    </div>
  );
}

/**
 * Live preview while `generate_image` is running. The tool streams progressive
 * renders as window events (it runs outside React), so this listens rather than
 * taking props. Shows the newest partial, blurred until it sharpens.
 */
function StreamingImagePreview() {
  const [frame, setFrame] = useState<{
    dataUrl?: string;
    title: string;
    index: number;
  } | null>(null);

  useEffect(() => {
    const onProgress = (event: Event) => {
      const detail = (event as CustomEvent<ImageProgressDetail>).detail;
      if (!detail) return;
      if (detail.status === "done" || detail.status === "error") {
        setFrame(null);
        return;
      }
      setFrame({
        dataUrl: detail.dataUrl,
        title: detail.title,
        index: detail.index ?? 0,
      });
    };
    window.addEventListener(IMAGE_PROGRESS_EVENT, onProgress);
    return () => window.removeEventListener(IMAGE_PROGRESS_EVENT, onProgress);
  }, []);

  if (!frame) return null;

  return (
    <div
      className={css({ marginTop: "0.75rem", display: "grid", gap: "0.5rem" })}
    >
      <div
        className={css({
          position: "relative",
          overflow: "hidden",
          borderRadius: "0.75rem",
          aspectRatio: "1 / 1",
          maxHeight: "22rem",
          backgroundColor: "color-mix(in srgb, var(--muted) 40%, transparent)",
        })}
      >
        {frame.dataUrl ? (
          <img
            src={frame.dataUrl}
            alt={`${frame.title} — partial render`}
            className={css({
              display: "block",
              height: "100%",
              width: "100%",
              objectFit: "cover",
              // Early passes are noisy; a little blur reads as "still resolving"
              // and clears as later frames arrive.
              filter: "blur(6px)",
              transition: "filter 400ms ease-out",
            })}
            style={{ filter: `blur(${Math.max(0, 6 - frame.index * 3)}px)` }}
          />
        ) : (
          <div
            className={cx(pulseClass, css({ height: "100%", width: "100%" }))}
          />
        )}
      </div>
      <div
        className={css({
          display: "flex",
          alignItems: "center",
          gap: "0.5rem",
          fontSize: "0.75rem",
          color: "var(--muted-foreground)",
        })}
      >
        <Spinner size={12} />
        <span>
          {frame.dataUrl ? "Refining image" : "Generating image"} ·{" "}
          {frame.title}
        </span>
      </div>
    </div>
  );
}

// Static renderer map for chat markdown. Hoisted to module scope so it is
// created once instead of rebuilt for every segment on every streaming token.
const MARKDOWN_COMPONENTS: Components = {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  pre: ({ children }: any) => {
    const code = Array.isArray(children) ? children[0] : children;
    const props = code?.props as
      | { className?: string; children?: string }
      | undefined;
    const lang = /language-(\w+)/
      .exec(props?.className ?? "")?.[1]
      ?.toLowerCase();
    const raw =
      typeof props?.children === "string"
        ? props.children
        : copyTextFromReactNode(children);
    if (lang === "mermaid") {
      return (
        <div
          className={css({
            marginBlock: "0.5rem",
            overflow: "auto",
            borderRadius: "0.5rem",
            border: "1px solid var(--border)",
            backgroundColor:
              "color-mix(in srgb, var(--muted) 30%, transparent)",
            padding: "1rem",
            _hover: {
              "& [data-copy-on-hover]": { opacity: 1 },
            },
          })}
        >
          <MermaidRenderer content={raw} />
          <div
            className={css({
              marginTop: "0.25rem",
              display: "flex",
              justifyContent: "flex-end",
            })}
          >
            <CopyButton
              text={raw.replace(/\n$/, "")}
              label="Copy diagram"
              className={css({
                opacity: 0,
                _focus: { opacity: 1 },
              })}
            />
          </div>
        </div>
      );
    }
    return (
      <div
        className={css({
          marginBlock: "0.5rem",
          _hover: { "& [data-copy-on-hover]": { opacity: 1 } },
        })}
      >
        <pre
          className={css({
            overflowX: "auto",
            borderRadius: "0.375rem",
            backgroundColor: "var(--muted)",
            padding: "0.75rem",
            fontSize: "0.75rem",
          })}
        >
          {children}
        </pre>
        <div
          className={css({
            marginTop: "0.25rem",
            display: "flex",
            justifyContent: "flex-end",
          })}
        >
          <CopyButton
            text={raw.replace(/\n$/, "")}
            label="Copy code"
            className={css({
              opacity: 0,
              _focus: { opacity: 1 },
            })}
          />
        </div>
      </div>
    );
  },
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  code: ({ className, children, ...props }: any) => {
    const isInline = !className?.includes("language-");
    if (isInline) {
      return (
        <code
          className={css({
            borderRadius: "0.25rem",
            backgroundColor: "var(--muted)",
            paddingInline: "0.375rem",
            paddingBlock: "0.125rem",
            fontFamily: "var(--mono-body)",
            fontSize: "0.875rem",
          })}
          {...props}
        >
          {children}
        </code>
      );
    }
    return (
      <code
        className={css({
          fontFamily: "var(--mono-body)",
          fontSize: "0.875rem",
        })}
        {...props}
      >
        {children}
      </code>
    );
  },
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  p: ({ children }: any) => (
    <p className={css({ marginBottom: "0.75rem", _last: { marginBottom: 0 } })}>
      {children}
    </p>
  ),
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ul: ({ children }: any) => (
    <ul
      className={css({
        marginBottom: "0.75rem",
        listStyleType: "disc",
        paddingLeft: "1.25rem",
      })}
    >
      {children}
    </ul>
  ),
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ol: ({ children }: any) => (
    <ol
      className={css({
        marginBottom: "0.75rem",
        listStyleType: "decimal",
        paddingLeft: "1.25rem",
      })}
    >
      {children}
    </ol>
  ),
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  li: ({ children }: any) => (
    <li className={css({ marginBottom: "0.25rem" })}>{children}</li>
  ),
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  h1: ({ children }: any) => (
    <h1
      className={css({
        marginTop: "1rem",
        marginBottom: "0.5rem",
        fontSize: "1.125rem",
        fontWeight: 600,
      })}
    >
      {children}
    </h1>
  ),
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  h2: ({ children }: any) => (
    <h2
      className={css({
        marginTop: "0.75rem",
        marginBottom: "0.5rem",
        fontSize: "1rem",
        fontWeight: 600,
      })}
    >
      {children}
    </h2>
  ),
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  h3: ({ children }: any) => (
    <h3
      className={css({
        marginTop: "0.5rem",
        marginBottom: "0.25rem",
        fontSize: "0.875rem",
        fontWeight: 600,
      })}
    >
      {children}
    </h3>
  ),
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  strong: ({ children }: any) => (
    <strong className={css({ fontWeight: 600 })}>{children}</strong>
  ),
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  em: ({ children }: any) => (
    <em className={css({ fontStyle: "italic" })}>{children}</em>
  ),
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  a: ({ children, href }: any) => (
    <a
      href={href}
      className={css({ color: "var(--primary)", textDecoration: "underline" })}
      target="_blank"
      rel="noreferrer"
    >
      {children}
    </a>
  ),
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  blockquote: ({ children }: any) => (
    <blockquote
      className={css({
        marginBlock: "0.5rem",
        borderLeft: "2px solid var(--border)",
        paddingLeft: "0.75rem",
        color: "var(--muted-foreground)",
      })}
    >
      {children}
    </blockquote>
  ),
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  table: ({ children }: any) => (
    <div
      className={css({
        marginBlock: "0.75rem",
        maxWidth: "100%",
        overflowX: "auto",
      })}
    >
      <table
        className={css({
          width: "max-content",
          minWidth: "100%",
          borderCollapse: "collapse",
          fontSize: "0.875rem",
        })}
      >
        {children}
      </table>
    </div>
  ),
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  thead: ({ children }: any) => (
    <thead
      className={css({
        borderBottom: "1px solid var(--border)",
        backgroundColor: "color-mix(in srgb, var(--muted) 50%, transparent)",
      })}
    >
      {children}
    </thead>
  ),
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  th: ({ children }: any) => (
    <th
      className={css({
        paddingInline: "0.75rem",
        paddingBlock: "0.5rem",
        textAlign: "left",
        fontWeight: 600,
      })}
    >
      {children}
    </th>
  ),
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  td: ({ children }: any) => (
    <td
      className={css({
        borderBottom: "1px solid var(--border)",
        paddingInline: "0.75rem",
        paddingBlock: "0.5rem",
      })}
    >
      {children}
    </td>
  ),
};

const MarkdownText = memo(function MarkdownText({
  text,
  documentScope,
  isRunning,
  autoRepair,
  diagnosticPart,
  learnerRequest,
  writtenAt,
}: {
  text: string;
  documentScope: string | OpenUIDocumentScope;
  isRunning?: boolean;
  autoRepair: boolean;
  diagnosticPart?: "ready" | "pending";
  /** Set only for a finished reply; lets a requested simulation come first. */
  learnerRequest?: string;
  writtenAt?: number;
}) {
  const developerMode = useContext(DeveloperChatDetails);
  const reader = useContext(ReaderContext);
  const displayText = stripArtifactLinks(text);
  // OpenUI is the streamable path. Text segments still flow through the legacy
  // tag parser so saved sessions and existing tools remain compatible.
  const segments = useMemo(
    () => parseOpenUIMessageSegments(displayText, documentScope),
    [displayText, documentScope],
  );
  const handsOnFirst = useMemo(
    () => isRunning || learnerRequest === undefined ? null : handsOnFirstLayout(segments, learnerRequest),
    [isRunning, learnerRequest, segments],
  );
  const rendered = segments.map((seg, i): ReactNode[] => {
        if (seg.type === "openui") {
          if (seg.format === "document") {
            if (seg.error) {
              return [<div key={`${seg.metadata.id}-${i}`} role="alert" className={css({ marginBlock: "0.75rem", borderRadius: "0.5rem", background: "color-mix(in srgb, var(--destructive) 10%, transparent)", padding: "0.75rem", color: "var(--destructive)" })}>
                This activity could not be displayed. Ask Keating to try it again.
                {developerMode && <details><summary>Development details</summary>{seg.error}</details>}
              </div>];
            }
            return [<KeatingOpenUIRenderer
              developerMode={developerMode}
              key={`${seg.metadata.id}-${seg.metadata.revision}-${i}`}
              document={seg.document}
              metadata={seg.metadata}
              isStreaming={!seg.complete}
			  sourceComplete={seg.complete}
            />];
          }
          return [
            <KeatingOpenUIRenderer
              developerMode={developerMode}
              key={`${seg.metadata.id}-${seg.metadata.revision}-${i}`}
              program={seg.program}
              autoRepair={autoRepair}
			  source={seg.rawProgram}
              metadata={seg.metadata}
			  sourceComplete={seg.complete}
              isStreaming={openUISegmentIsStreaming(Boolean(isRunning), seg)}
            />,
          ];
        }
        return parseInteractiveSegments(seg.content)
          .filter(
            (legacy) => legacy.type !== "question" && legacy.type !== "quiz",
          )
          .map((legacy, legacyIndex) => {
            const card = renderInteractiveSegment(
              legacy,
              `${i}-${legacyIndex}`,
            );
            if (card !== null) return card;
            return <Prose className="ch-reading" key={`${i}-${legacyIndex}`}>
              {reader && diagnosticPart && legacy.type === "text"
                ? <ReaderReply reader={reader} content={legacy.content} writtenAt={writtenAt} streaming={isRunning} />
                : <MarkdownBlock content={legacy.type === "text" ? legacy.content : ""} streaming={isRunning} />}
            </Prose>;
          });
  });
  // One flat keyed list in both orders, so the control keeps its identity and
  // state when a finished reply moves it ahead of the prose written before it.
  const ordered = handsOnFirst
    ? [
        ...rendered[handsOnFirst.control]!,
        <HandsOnExplanation key="hands-on-explanation">
          {handsOnFirst.lead.flatMap((index) => rendered[index]!)}
        </HandsOnExplanation>,
        ...rendered.slice(handsOnFirst.control + 1).flat(),
      ]
    : rendered.flat();
  return (
    <div
      data-chat-prose=""
      data-openui-diagnostic-part={diagnosticPart}
      data-hands-on-first={handsOnFirst ? "" : undefined}
      className={css({
        overflowWrap: "break-word",
        fontSize: "0.6875rem",
        lineHeight: "1.125rem",
        sm: { fontSize: "0.875rem", lineHeight: "1.5rem" },
      })}
    >
      <ArtifactChips text={text} />
      {ordered}
      {isRunning ? (
        <span className={cx(pulseClass, css({ marginLeft: "0.125rem" }))}>
          |
        </span>
      ) : null}
    </div>
  );
});

export function ReasoningPart({
  text,
  show = true,
  defaultOpen = false,
}: {
  text: string;
  status?: { type: string };
  show?: boolean;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);

  useEffect(() => {
    setOpen(defaultOpen);
  }, [defaultOpen]);

  if (!show) return null;
  if (!text.trim()) return null;
  return (
    <details
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
      className={css({
        marginBottom: "0.75rem",
        borderRadius: "0.375rem",
        border: "1px solid var(--border)",
        backgroundColor: "color-mix(in srgb, var(--muted) 40%, transparent)",
        paddingInline: "0.75rem",
        paddingBlock: "0.5rem",
        fontSize: "0.75rem",
        color: "var(--muted-foreground)",
      })}
    >
      <summary
        className={css({
          display: "flex",
          cursor: "pointer",
          listStyle: "none",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "0.5rem",
          fontWeight: 500,
        })}
      >
        <span
          className={css({
            display: "flex",
            alignItems: "center",
            gap: "0.375rem",
          })}
        >
          <KeatingGlyph name="chevr"
            size={13}
            className={css({
              flexShrink: 0,
              transitionProperty: "transform",
              transitionDuration: "150ms",
              transform: open ? "rotate(90deg)" : "rotate(0deg)",
            })}
          />
          <span>Reasoning</span>
        </span>
        <CopyButton text={text} label="Copy" />
      </summary>
      <div
        className={cx(
          "keating-reasoning-markdown",
          css({
            marginTop: "0.5rem",
            overflowWrap: "break-word",
          }),
        )}
      >
        <ReactMarkdown
          remarkPlugins={[remarkGfm, remarkMath]}
          rehypePlugins={[rehypeKatex]}
          components={MARKDOWN_COMPONENTS}
        >
          {normalizeLatexDelimiters(text)}
        </ReactMarkdown>
      </div>
    </details>
  );
}

function formatToolResult(result: unknown) {
  if (result === undefined) return "";
  if (typeof result === "string") {
    // Flue persists JSON tool outputs as text in its model-facing result.
    try {
      const parsed: unknown = JSON.parse(result);
      if (parsed && typeof parsed === "object" && "content" in parsed && Array.isArray(parsed.content)) return formatToolResult(parsed.content);
    } catch { /* Plain text tool results need no decoding. */ }
    return result;
  }
  if (result && typeof result === "object" && "content" in result) {
    return formatToolResult(result.content);
  }
  if (Array.isArray(result)) {
    const text = result
      .map((part) => {
        if (part?.type === "text" && typeof part.text === "string")
          return part.text;
        return "";
      })
      .filter(Boolean)
      .join("\n");
    if (text) return formatToolResult(text);
  }
  return JSON.stringify(result, null, 2);
}

function ToolPart({
  toolName,
  toolCallId,
  args,
  result,
  isError,
  status,
  showDetails,
  showRawErrors,
  onImageGenerationModelSelect,
}: {
  toolName: string;
  toolCallId?: string;
  args?: unknown;
  result?: unknown;
  isError?: boolean;
  status?: { type: string };
  showDetails?: boolean;
  showRawErrors?: boolean;
  onImageGenerationModelSelect?: () => void;
}) {
  const resultText = formatToolResult(result);
  const state = resolveToolVisualState({ result, isError, status });
  const nativeRoot = useRef<HTMLDivElement>(null);
  const sessionId = useContext(OpenUISessionScopeContext);
  const nativeSource = useAuiState(({ message }) => {
    const origins = message.metadata.custom?.keatingNativeOrigins as Array<[string, string]> | undefined;
    return origins?.find(([id]) => id === toolCallId)?.[1];
  });
  useEffect(() => {
    if (toolName === "interactive_page" && state === "success" && toolCallId && nativeSource && sessionId && nativeRoot.current) {
      return observeNativeToolCards(nativeRoot.current, sessionId, toolCallId, nativeSource);
    }
  }, [toolName, toolCallId, sessionId, nativeSource, state]);

  // Older tool results can contain legacy quiz, goal, or animation tags. Keep
  // them renderable for saved sessions, independent of the details toggle.
  const interactiveCards =
    state === "success" ? extractInteractiveCards(resultText) : [];
  if (interactiveCards.length > 0) {
    return <div ref={nativeRoot} className={css({ width: "100%" })}>{interactiveCards}</div>;
  }

  const stateClass =
    state === "error"
      ? css({
          borderColor:
            "color-mix(in srgb, var(--destructive) 60%, transparent)",
          backgroundColor:
            "color-mix(in srgb, var(--destructive) 10%, transparent)",
          color: "var(--destructive)",
        })
      : state === "running"
        ? css({
            borderColor: "rgb(245 158 11 / 0.6)",
            backgroundColor: "rgb(34 197 94 / 0.1)",
            color: "rgb(217 119 6)",
            _dark: { color: "rgb(252 211 77)" },
          })
        : css({
            borderColor: "rgb(16 185 129 / 0.6)",
            backgroundColor: "rgb(16 185 129 / 0.1)",
            color: "rgb(4 120 87)",
            _dark: { color: "rgb(110 231 183)" },
          });
  const classifiedError = state === "error" ? classifyError(resultText) : null;
  return (
    <div
      className={cx(
        stateClass,
        css({
          marginBlock: "0.5rem",
          width: "100%",
          borderRadius: "0.375rem",
          borderWidth: "1px",
          paddingInline: "0.75rem",
          paddingBlock: "0.5rem",
          fontSize: "0.75rem",
        }),
      )}
    >
      <div
        className={css({
          display: "flex",
          minWidth: 0,
          flexWrap: "wrap",
          alignItems: "center",
          gap: "0.5rem",
        })}
      >
        {state === "running" ? <Spinner size={14} /> : <KeatingGlyph name={state === "error" ? "alert" : "check"} size={14} />}
        <KeatingGlyph name="tool" size={13} />
        <span className={css({ fontWeight: 500 })}>Tool</span>
        <span
          className={css({
            maxWidth: "100%",
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            borderRadius: "0.25rem",
            backgroundColor:
              "color-mix(in srgb, var(--background) 70%, transparent)",
            paddingInline: "0.375rem",
            paddingBlock: "0.125rem",
            fontFamily: "var(--mono-body)",
            color: "var(--foreground)",
          })}
        >
          {toolName}
        </span>
        <span
          className={css({
            marginLeft: "auto",
            flexShrink: 0,
            textTransform: "uppercase",
            letterSpacing: "0.025em",
          })}
        >
          {state}
        </span>
      </div>
      {state === "running" && toolName === "generate_image" && (
        <StreamingImagePreview />
      )}
      {state === "running" && toolName === "animate" && (
        <StreamingAnimationPreview />
      )}
      {showDetails &&
      args !== undefined &&
      Object.keys(args as Record<string, unknown>).length > 0 ? (
        <details
          open
          className={css({
            marginTop: "0.5rem",
            color: "color-mix(in srgb, var(--foreground) 80%, transparent)",
          })}
        >
          <summary
            className={css({
              display: "flex",
              cursor: "pointer",
              listStyle: "none",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "0.5rem",
            })}
          >
            <span
              className={css({
                display: "inline-flex",
                alignItems: "center",
                gap: "0.25rem",
              })}
            >
              <KeatingGlyph name="chevr" size={13} />
              Arguments
            </span>
            <CopyButton text={JSON.stringify(args, null, 2)} label="Copy" />
          </summary>
          <JsonCrackBlock value={args} maxHeight="16rem" title="Arguments" />
        </details>
      ) : null}
      {state === "error" ? (
        <div className={css({ marginTop: "0.5rem" })}>
          {classifiedError && (
            <ErrorBadge
              classified={classifiedError}
              rawMessage={resultText}
              showRaw={!!showRawErrors}
            />
          )}
          {toolName === "generate_image" && onImageGenerationModelSelect && (
            <ImageGenerationRetryButton
              onRetry={onImageGenerationModelSelect}
            />
          )}
          {showDetails && classifiedError && diagnosticsSummaryForFailure(classifiedError, `${toolName} tool`) && (
            <ErrorDiagnosticsActions summary={diagnosticsSummaryForFailure(classifiedError, `${toolName} tool`)!} />
          )}
        </div>
      ) : showDetails && resultText ? (
        <div
          className={css({ marginTop: "0.5rem", color: "var(--foreground)" })}
        >
          {typeof result === "object" && result !== null ? (
            <JsonCrackBlock value={result} maxHeight="16rem" title="Result" />
          ) : (
            <>
              <div
                className={css({
                  marginBottom: "0.25rem",
                  display: "flex",
                  justifyContent: "flex-end",
                })}
              >
                <CopyButton text={resultText} label="Copy output" />
              </div>
              <pre
                className={css({
                  maxHeight: "11rem",
                  overflow: "auto",
                  whiteSpace: "pre-wrap",
                  fontFamily: "var(--mono-body)",
                  lineHeight: "1.25rem",
                })}
              >
                {resultText}
              </pre>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}

type MessagePartOptions = {
  showToolUi: boolean;
  showRawErrors: boolean;
  showReasoning: boolean;
  autoExpandReasoning: boolean;
  onImageGenerationModelSelect?: () => void;
};
const MessagePartOptionsContext = createContext<MessagePartOptions>({
  showToolUi: false,
  showRawErrors: false,
  showReasoning: false,
  autoExpandReasoning: false,
});

// Message part renderers keep one identity for the life of the app. Built per call, a change to any option
// (or to the image-model callback, which changes with the session) gave every part a new component type and
// React remounted all message content — re-parsing markdown and code for the whole transcript.
function TextPartWithOptions(props: any) {
  const { showRawErrors } = useContext(MessagePartOptionsContext);
  return <StreamingTextPart {...props} showRawErrors={showRawErrors} />;
}
function ReasoningPartWithOptions(props: Parameters<typeof ReasoningPart>[0]) {
  const { showReasoning, autoExpandReasoning } = useContext(MessagePartOptionsContext);
  return <div data-quote-exclude="" style={{ display: "contents" }}><ReasoningPart
    {...props}
    show={showReasoning}
    defaultOpen={autoExpandReasoning}
  /></div>;
}
function ToolPartWithOptions(props: Parameters<typeof ToolPart>[0]) {
  const { showToolUi, showRawErrors, onImageGenerationModelSelect } = useContext(MessagePartOptionsContext);
  return <div data-quote-exclude="" style={{ display: "contents" }}>{
    isWebSearchToolName(props.toolName) ? (
      <MessageWebSearchPart {...props} />
    ) : (
      <ToolPart
        {...props}
        showDetails={showToolUi}
        showRawErrors={showRawErrors}
        onImageGenerationModelSelect={onImageGenerationModelSelect}
      />
    )}</div>;
}
const MESSAGE_PART_COMPONENTS = {
  Text: TextPartWithOptions,
  Image: ImagePart,
  File: FilePart,
  Reasoning: ReasoningPartWithOptions,
  tools: { Fallback: ToolPartWithOptions },
};
type MessagePartComponents = typeof MESSAGE_PART_COMPONENTS;

function assistantContentFromAgentContent(content: unknown, formatAttachments = true) {
  if (typeof content === "string")
    return [{ type: "text" as const, text: content }];
  if (!Array.isArray(content)) return [{ type: "text" as const, text: "" }];
  type LearnerPart =
    | { type: "text"; text: string }
    | { type: "file"; filename?: string; data: string; mimeType: string }
    | { type: "image"; image: string; filename?: string };
  return content
    .flatMap((part: any): LearnerPart | LearnerPart[] => {
      if (part?.type === "text") {
        if (!formatAttachments) return { type: "text" as const, text: part.text ?? "" };
        // An attached file shows as the file (and its first page, when one was drawn), not its extracted text.
        const segments = attachmentSegments(part.text ?? "");
        // The picture and the stored document belong to the one file this part was made for.
        const single = segments.filter(segment => segment.type === "attachment").length === 1;
        const preview = single ? attachmentPreviewOf(part) : undefined;
        const document = single ? attachmentDocumentOf(part) : undefined;
        return segments.map(segment => segment.type === "text"
          ? { type: "text" as const, text: segment.text }
          : { type: "file" as const, filename: segment.file.name, data: preview ?? "",
              mimeType: `${segment.file.type || "application/octet-stream"};${ATTACHMENT_DETAIL_PARAM}=${encodeURIComponent(attachmentDetail(segment.file))}${segment.file.warning ? `;keating-warning=${encodeURIComponent(segment.file.warning)}` : ""}${document ? `;${ATTACHMENT_DOCUMENT_PARAM}=${document}` : ""}` });
      }
      if (part?.type === "audio") return {type: "file" as const, mimeType: part.mimeType, data: `data:${part.mimeType};base64,${part.data}`, filename: part.filename};
      if (part?.type === "image") {
        return {
          type: "image" as const,
          image: `data:${part.mimeType};base64,${part.data}`,
          filename: part.filename,
        };
      }
      return { type: "text" as const, text: textFromContent([part]) };
    })
    .filter((part) => part.type !== "text" || part.text);
}

function foldToolResults(messages: AgentMessage[]): AgentMessage[] {
  const folded: AgentMessage[] = [];
  const assistantByToolCallId = new Map<string, any>();

  for (const message of messages) {
    const msg = message as any;
    if (msg.role === "assistant" && Array.isArray(msg.content)) {
      const clone = {
        ...msg,
        content: msg.content.map((part: any) => ({ ...part })),
      };
      for (const part of clone.content) {
        if (part?.type === "toolCall" && part.id) {
          assistantByToolCallId.set(part.id, part);
        }
      }
      folded.push(clone as AgentMessage);
      continue;
    }

    if (msg.role === "toolResult") {
      const toolCall = assistantByToolCallId.get(msg.toolCallId);
      if (toolCall) {
        toolCall.__toolResult = msg.content;
        toolCall.__toolDetails = msg.details;
        toolCall.__toolError = msg.isError;
        toolCall.__toolResultReceived = true;
        continue;
      }
    }

    folded.push(message);
  }

  return folded;
}

function filterSpeechMessages(
  messages: AgentMessage[],
  speechEnabled: boolean,
): AgentMessage[] {
  if (speechEnabled) return messages;
  return messages
    .map((message) => {
      const msg = message as any;
      if (msg.role === "toolResult" && msg.toolName === KEATING_VOICE_TOOL_NAME)
        return null;
      if (msg.role !== "assistant" || !Array.isArray(msg.content))
        return message;

      const content = msg.content.filter(
        (part: any) =>
          !(part?.type === "toolCall" && part.name === KEATING_VOICE_TOOL_NAME),
      );
      if (content.length === msg.content.length) return message;
      return { ...msg, content } as AgentMessage;
    })
    .filter((message): message is AgentMessage => message !== null);
}


function hasRenderableAssistantContent(content: unknown): boolean {
  if (!Array.isArray(content))
    return typeof content === "string" && content.trim().length > 0;
  return content.some((part: any) => {
    if (part?.type === "text")
      return typeof part.text === "string" && part.text.trim().length > 0;
    if (part?.type === "thinking")
      return (
        typeof part.thinking === "string" && part.thinking.trim().length > 0
      );
    if (part?.type === "reasoning")
      return typeof part.text === "string" && part.text.trim().length > 0;
    if (part?.type === "toolCall") return true;
    if (part?.type === "image") return true;
    return false;
  });
}

function isSameStreamingAssistantMessage(
  message: unknown,
  streamingMessage: unknown,
): boolean {
  const left = message as any;
  const right = streamingMessage as any;
  if (!left || !right) return false;
  if (left === right) return true;
  if (left.role !== "assistant" || right.role !== "assistant") return false;
  if (left.timestamp !== right.timestamp) return false;
  return (
    JSON.stringify(left.content ?? null) ===
    JSON.stringify(right.content ?? null)
  );
}

function visibleAgentMessages(
  agent: FlueConversation | null,
  speechEnabled: boolean,
): AgentMessage[] {
  if (!agent) return [];
  const messages = [...agent.context.messages];
  const streamingMessage = agent.context.streamingMessage as any;
  if (
    streamingMessage?.role === "assistant" &&
    hasRenderableAssistantContent(streamingMessage.content)
  ) {
    const alreadyVisible = messages.some((message) =>
      isSameStreamingAssistantMessage(message, streamingMessage),
    );
    if (!alreadyVisible) {
      messages.push({
        ...streamingMessage,
        __keatingStreaming: true,
        content: Array.isArray(streamingMessage.content)
          ? streamingMessage.content.map((part: any) => ({ ...part }))
          : streamingMessage.content,
      } as AgentMessage);
    }
  }
  return mergeConsecutiveAssistantMessages(
    foldToolResults(filterSpeechMessages(messages, speechEnabled)),
  );
}

function normalizeReasoningText(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function normalizeAssistantContentParts(parts: any[]): any[] {
  const normalized: any[] = [];

  for (const part of parts) {
    if (part.type !== "reasoning") {
      normalized.push(part);
      continue;
    }

    const text = part.text ?? "";
    const key = normalizeReasoningText(text);
    if (!key) continue;

    const last = normalized.at(-1);
    if (last?.type === "reasoning") {
      const lastText = last.text ?? "";
      const lastKey = normalizeReasoningText(lastText);
      if (lastKey === key) continue;
      if (lastKey.includes(key)) continue;
      if (key.includes(lastKey)) {
        last.text = text;
        continue;
      }
      last.text = `${lastText.trim()}\n\n${text.trim()}`;
      continue;
    }

    const duplicateIndex = normalized.findIndex((candidate) => {
      if (candidate.type !== "reasoning") return false;
      const candidateKey = normalizeReasoningText(candidate.text ?? "");
      return (
        candidateKey === key ||
        candidateKey.includes(key) ||
        key.includes(candidateKey)
      );
    });
    if (duplicateIndex !== -1) {
      const duplicate = normalized[duplicateIndex];
      const duplicateKey = normalizeReasoningText(duplicate.text ?? "");
      if (key.length > duplicateKey.length) duplicate.text = text;
      continue;
    }

    normalized.push(part);
  }

  return normalized;
}

function assistantHasPendingToolCalls(content: unknown): boolean {
  if (!Array.isArray(content)) return false;
  return content.some(toolCallIsPending);
}

function assistantHasToolCalls(content: unknown): boolean {
  return (
    Array.isArray(content) &&
    content.some((part: any) => part?.type === "toolCall")
  );
}

type ReplyStatus = NonNullable<ThreadMessageLike["status"]>;

/** Failures a retry cannot fix; the chat offers no retry for these. */
const NOT_RETRYABLE = new Set(["auth", "billing", "provider-billing", "context-length", "invalid-request", "safety"]);

/**
 * Only the last reply can be running. While its tools execute the agent is still
 * running, but a reply whose tool calls all have results is already complete.
 */
function replyStatus(msg: any, isLastMessage: boolean, isRunning: boolean): ReplyStatus {
  const toolsSettled = assistantHasToolCalls(msg.content) && !assistantHasPendingToolCalls(msg.content);
  if (isRunning && isLastMessage && !toolsSettled && (msg.__keatingStreaming === true || msg.stopReason == null)) {
    return { type: "running" };
  }
  if (msg.stopReason === "error") {
    return { type: "incomplete", reason: "error", error: msg.errorMessage ?? "Assistant response failed" };
  }
  if (msg.stopReason === "aborted") return { type: "incomplete", reason: "cancelled" };
  return { type: "complete", reason: "stop" };
}

function assistantReplyParts(msg: any, index: number, streamingLast: boolean): any[] {
  if (!Array.isArray(msg.content)) return assistantTextParts(textFromContent(msg.content));
  return msg.content.flatMap((part: any) => {
    if (part?.type === "thinking") return [{ type: "reasoning" as const, text: part.thinking ?? "" }];
    if (part?.type !== "toolCall") return assistantTextParts(part?.text ?? "");
    const missingResult = toolCallEndedWithoutResult(part, streamingLast);
    return [{
      type: "tool-call" as const,
      toolCallId: part.id ?? `tool-${index}`,
      toolName: part.name ?? "tool",
      args: part.arguments ?? {},
      argsText: JSON.stringify(part.arguments ?? {}),
      result: missingResult ? MISSING_TOOL_RESULT_MESSAGE : foldedToolResult(part),
      isError: part.__toolError === true || missingResult,
    }];
  });
}

/** A failed or stopped reply that wrote nothing says what happened instead of showing a blank row. */
function failureFallbackText(msg: any, status: ReplyStatus, content: any[]): string | undefined {
  if (status.type !== "incomplete" || content.some((part: any) => part.type === "text" && part.text)) return undefined;
  if (status.reason === "error") return `${ERROR_TEXT_PREFIX}${msg.errorMessage ?? "Assistant response failed"}`;
  if (status.reason === "cancelled") return msg.errorMessage ?? "Response interrupted before it finished.";
  return undefined;
}

function replyFailureMetadata(msg: any, status: ReplyStatus, isLastMessage: boolean, fallbackProvider?: string) {
  const authError = authErrorFromAgentMessage(msg, fallbackProvider);
  const incomplete = status.type === "incomplete";
  const cancelled = incomplete && status.reason === "cancelled";
  const llmFailure = incomplete
    ? classifyLlmError(msg.errorMessage ?? (cancelled ? "Request aborted" : "Assistant response failed"))
    : null;
  const hostedFailure = msg.stopReason === "error" ? readHostedFailure(msg.errorMessage) : undefined;
  const retryable = isLastMessage && incomplete && (hostedFailure?.wallet || !NOT_RETRYABLE.has(llmFailure?.category ?? ""));
  if (!authError && !llmFailure && !retryable && msg.__keatingPrefillStatus !== true) return undefined;
  return {
    custom: {
      keatingAuthError: authError,
      keatingLlmFailure: llmFailure,
      keatingProvider: hostedFailure ? "notorganic" : msg.provider ?? fallbackProvider,
      keatingFailureMessage: msg.errorMessage,
      keatingFailedLastTurn: isLastMessage && incomplete,
      keatingRetryAttempts: typeof msg.__keatingRetryAttempts === "number" ? Math.max(1, Math.round(msg.__keatingRetryAttempts)) : 1,
      keatingRetryExhausted: msg.__keatingRetryExhausted === true,
      keatingRetryable: retryable,
      keatingPrefillStatus: msg.__keatingPrefillStatus === true,
    },
  };
}

function assistantReplyRow(msg: any, index: number, totalMessages: number, isRunning: boolean, createdAt: Date, fallbackProvider?: string): ThreadMessageLike {
  const isLastMessage = index === totalMessages - 1;
  const status = replyStatus(msg, isLastMessage, isRunning);
  const content = normalizeAssistantContentParts(assistantReplyParts(msg, index, isRunning && isLastMessage));
  const fallback = failureFallbackText(msg, status, content);
  if (fallback !== undefined) content.unshift({ type: "text" as const, text: fallback });
  return {
    id: `assistant-${index}-${msg.timestamp ?? ""}`,
    role: "assistant",
    createdAt,
    status,
    content,
    metadata: replyFailureMetadata(msg, status, isLastMessage, fallbackProvider),
  };
}

function toolResultRow(msg: any, index: number, createdAt: Date): ThreadMessageLike {
  const missingResult = !hasMeaningfulToolResult(msg.content) && !hasMeaningfulToolResult(msg.details);
  const failed = msg.isError === true || missingResult;
  const summary = missingResult
    ? MISSING_TOOL_RESULT_MESSAGE
    : textFromContent(msg.content) || JSON.stringify(msg.details, null, 2);
  return {
    id: `tool-${index}-${msg.toolCallId ?? ""}`,
    role: "assistant",
    createdAt,
    status: failed ? { type: "incomplete", reason: "error", error: summary } : { type: "complete", reason: "stop" },
    content: [{ type: "text", text: `${failed ? ERROR_TEXT_PREFIX : ""}Tool ${msg.toolName ?? "result"}:\n${summary}` }],
  };
}

function learnerRow(message: AgentMessage, index: number, createdAt: Date): ThreadMessageLike {
  const msg = message as any;
  const textOnly = msg.keatingTextOnlyComposer === true;
  const content = assistantContentFromAgentContent(msg.content, !textOnly);
  const literalAttachmentText = textOnly && content.some(part => part.type === "text" && part.text.includes('<attachment name="'));
  const privateFork = isPrivateForkContextMessage(message);
  return {
    id: `user-${index}-${msg.timestamp ?? ""}`,
    role: "user",
    createdAt,
    content,
    // Presentation metadata only: preserve the full user-role seed for the model.
    ...(privateFork || literalAttachmentText ? { metadata: { custom: {
      ...(privateFork ? { keatingPrivateFork: msg.keatingPrivateFork } : {}),
      ...(literalAttachmentText ? { keatingLiteralAttachmentText: true } : {}),
    } } } : {}),
  };
}

/** One saved agent message as an assistant-ui row: a reply, a tool result, or a learner turn. */
function toAssistantMessage(
  message: AgentMessage,
  index: number,
  totalMessages: number,
  isRunning: boolean,
  fallbackProvider?: string,
): ThreadMessageLike {
  const msg = message as any;
  const createdAt = typeof msg.timestamp === "number" ? new Date(msg.timestamp) : new Date();
  if (msg.role === "assistant") return assistantReplyRow(msg, index, totalMessages, isRunning, createdAt, fallbackProvider);
  if (msg.role === "toolResult") return toolResultRow(msg, index, createdAt);
  return learnerRow(message, index, createdAt);
}

/** Render the SDK projection directly: stable Flue identities and explicit tool states. */
function flueThreadMessage(message: KeatingFlueConversationMessage, running: boolean): ThreadMessageLike {
  let literalAttachmentText = false;
  const content = message.parts.flatMap((part): any[] => {
    if (part.type === "text") {
      if (message.role === "user" && part.text.includes('<attachment name="')) {
        if (message.keatingLiteralAttachmentText || !part.text.includes("</attachment>")) {
          literalAttachmentText = true;
          return [{ type: "text", text: part.text }];
        }
        return assistantContentFromAgentContent(message.keatingLearnerText ?? [part]);
      }
      return assistantTextParts(part.text);
    }
    if (part.type === "reasoning") return [{ type: "reasoning", text: part.text }];
    if (part.type === "file" && part.url) return part.mediaType?.startsWith("audio/")
      ? [{type: "file", mimeType: part.mediaType, data: part.url, filename: part.filename}]
      : [{ type: "image", image: part.url }];
    if (part.type === "dynamic-tool") {
      const output = part.state === "output-available" ? part.output : undefined;
      return [{ type: "tool-call", toolCallId: part.toolCallId, toolName: part.toolName,
        args: part.input, argsText: JSON.stringify(part.input),
        result: part.state === "output-error" ? part.errorText : output,
        isError: part.state === "output-error" }];
    }
    return [];
  });
  const failed = message.settlement?.outcome;
  const active = running && message.parts.some(part =>
    ((part.type === "text" || part.type === "reasoning") && part.state === "streaming") ||
    (part.type === "dynamic-tool" && part.state === "input-available"));
  return { id: message.id, role: message.role === "user" ? "user" : "assistant", content,
    ...(typeof message.metadata?.timestamp === "number" ? { createdAt: new Date(message.metadata.timestamp) } : {}),
    ...(message.role !== "user" ? { status: failed ? { type: "incomplete", reason: failed === "aborted" ? "cancelled" : "error" } :
      active ? { type: "running" } : { type: "complete", reason: "stop" } } : {}),
    metadata: { custom: { ...message.metadata, keatingRetryable: !!failed,
      ...(literalAttachmentText ? { keatingLiteralAttachmentText: true } : {}),
    } },
  } as ThreadMessageLike;
}

function messagesFromLiveTranscript(
  agent: FlueConversation,
  turns: LiveTranscriptTurn[],
  board: readonly LiveBoardCard[] = [],
): AgentMessage[] {
  const messages: AgentMessage[] = [];
  let timestamp = Date.now();
  for (const turn of liveTurnsWithBoard(turns, board)) {
    if (turn.user.trim()) {
      messages.push({
        role: "user",
        content: [{ type: "text", text: turn.user.trim() }],
        timestamp: timestamp++,
      } as AgentMessage);
    }
    if (turn.assistant.trim()) {
      messages.push({
        role: "assistant",
        content: [{ type: "text", text: turn.assistant.trim() }],
        api: agent.context.model.api,
        provider: agent.context.model.provider,
        model: agent.context.model.id,
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: "stop",
        timestamp: timestamp++,
      } as AgentMessage);
    }
  }
  return messages;
}

function makePrefillStatusMessage(agent: FlueConversation, step: number, timestamp: number): AgentMessage {
  return {
    role: "assistant",
    content: [
      {
        type: "text",
        text: PREFILL_STATUS_LINES[step % PREFILL_STATUS_LINES.length],
      },
    ],
    api: agent.context.model.api,
    provider: agent.context.model.provider,
    model: agent.context.model.id,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        total: 0,
      },
    },
    timestamp,
    __keatingPrefillStatus: true,
  } as unknown as AgentMessage;
}

function enterStarter(element: HTMLButtonElement | null) {
  if (!element || !motionAllowed()) return;
  const index = Number(element.dataset.position);
  const animation = animate(element, { scale: [.96, 1], opacity: [.7, 1] },
    { ...SPRING, delay: .035 * index });
  return () => animation.stop();
}

export function SuggestedPrompts({
  onSelect,
  initialPrompts,
  model,
  heading,
  description, cardsHost, seated = false,
}: {
  onSelect: (
    text: string,
    context: Pick<StarterPrompt, "label" | "domain"> & { position: number },
  ) => void;
  initialPrompts?: readonly StarterPrompt[];
  /** Currently selected chat model; enables the personalized opening. */
  model?: Model<Api> | null;
  heading?: string;
  description?: string;
  cardsHost?: HTMLDivElement | null;
  seated?: boolean;
}) {
  const [prompts, setPrompts] = useState(() =>
    initialPrompts
      ? [...initialPrompts]
      : pickDiverseStarterPrompts(STARTER_PROMPTS, 6),
  );
  const [greeting, setGreeting] = useState<string | null>(null);

  const posthog = usePostHog();
  const exposureCapturedRef = useRef(false);

  useEffect(() => {
    if (exposureCapturedRef.current) return;
    exposureCapturedRef.current = true;
    posthog.capture("starter_prompts_viewed", {
      prompt_count: prompts.length,
      model: model ? `${model.provider}/${model.id}` : "unavailable",
      provider: model?.provider ?? "unavailable",
    });
  }, [model, posthog, prompts.length]);

  // With a usable model, replace the generic header with a greeting tailored
  // to the learner's history and surface model-suggested next steps. Without
  // one (or without history) the generic experience stays.
  useEffect(() => {
    if (!model || initialPrompts?.length) return;
    let cancelled = false;
    getTailoredOpening(model)
      .then((opening) => {
        if (cancelled || !opening) return;
        setGreeting(opening.greeting);
        posthog.capture("tailored_opening_loaded", {
          prompt_count: opening.prompts.length,
          model: `${model.provider}/${model.id}`,
          provider: model.provider,
        });
        if (opening.prompts.length > 0) {
          setPrompts((prev) => {
            const seen = new Set(prev.map((p) => p.text));
            return [
              ...opening.prompts.filter((p) => !seen.has(p.text)),
              ...prev,
            ];
          });
        }
      })
      .catch((error) => {
        console.warn("Tailored opening unavailable:", error);
      });
    return () => {
      cancelled = true;
    };
  }, [initialPrompts, model?.provider, model?.id, posthog]);

  const phone = useMediaQuery("(max-width: 639px)");
  const visible = prompts.slice(0, phone ? 4 : 6);
  const refresh = () => {
    const pool = [...prompts.slice(visible.length), ...(initialPrompts ?? []), ...STARTER_PROMPTS];
    const unused = [...new Map(pool.map(prompt => [prompt.text, prompt])).values()]
      .filter(prompt => !visible.some(shown => shown.text === prompt.text));
    setPrompts(pickDiverseStarterPrompts(unused, 6));
  };
  const cards = <>
    <div className="ch-starters">
      {visible.map((p, position) => <button type="button" key={p.text} data-position={position} ref={enterStarter}
        onClick={() => onSelect(p.text, { label: p.label, domain: p.domain, position })}>
        <small>{p.label}</small><CodeSpans text={p.text} />{p.detail && <span className="ch-starter-detail">{p.detail}</span>}
      </button>)}
    </div>
    <div className="ch-empty-footer">
      <button type="button" className="ch-other" onClick={refresh}><KeatingGlyph name="refresh" size={14} /> Other suggestions</button>
      <span>keating won&apos;t give you the answer — <em>that&apos;s the point</em></span>
    </div>
  </>;
  return <section className="ch-empty">
    <ShaderSurface effect="field" />
    <div className="ch-greeting">
      {!seated && <KeatingBot state="greeting" size={52} label="" />}
      <h1>{heading ?? greeting ?? "What do you want to understand?"}</h1>
      <p>{description ?? <>Ask in your own words or choose a starting point.{!phone && " Keating will begin from what you already know."}</>}</p>
    </div>
    {phone || cardsHost === undefined ? cards : cardsHost ? createPortal(cards, cardsHost) : null}
  </section>;
}


function WebGroundingHint({
  hasUrl,
  hasGoogleKey,
  groundingEnabled,
  usingGoogleModel,
}: {
  hasUrl: boolean;
  hasGoogleKey: boolean | null;
  groundingEnabled: boolean;
  usingGoogleModel: boolean;
}) {
  if (!hasUrl) return null;

  const needsKey = hasGoogleKey === false;
  const needsGrounding = !groundingEnabled;
  const needsGoogleModel = !usingGoogleModel;
  if (!needsKey && !needsGrounding && !needsGoogleModel) return null;

  return (
    <div
      className={css({
        borderRadius: "0.375rem",
        border: "1px solid var(--border)",
        backgroundColor: "color-mix(in srgb, var(--muted) 30%, transparent)",
        paddingInline: "0.75rem",
        paddingBlock: "0.5rem",
        fontSize: "0.75rem",
        lineHeight: "1.25rem",
        color: "var(--muted-foreground)",
      })}
    >
      <span className={css({ fontWeight: 500, color: "var(--foreground)" })}>
        URL detected.
      </span>{" "}
      To let Keating read current web pages, use a Google Gemini model with
      Google web grounding enabled
      {needsKey ? " and add a Google API key" : ""}.
      {needsKey && (
        <>
          {" "}
          Get one from{" "}
          <a
            className={css({
              color: "var(--primary)",
              textDecoration: "underline",
              textUnderlineOffset: "2px",
            })}
            href="https://aistudio.google.com/app/apikey"
            target="_blank"
            rel="noreferrer"
          >
            Google AI Studio
          </a>
          , then paste it in Settings → Providers & Models → Google Gemini.
        </>
      )}
      {needsGrounding &&
        " Turn on Settings → Interface → Google web grounding."}
      {needsGoogleModel &&
        " Select a Google Gemini model for grounded web results."}
    </div>
  );
}

/** Once Flue captures streamed text, one row can also carry the local stop or retry controls. */
function capturedStoppedReplies(
  native: readonly FlueConversationMessage[],
  local: readonly AgentMessage[],
  originals: readonly AgentMessage[],
): Map<string, AgentMessage> {
  const captures = new Map<string, AgentMessage>();
  const stopped = new Set(local.filter(message => message.role === "assistant" && (message.stopReason === "aborted" || message.stopReason === "error")
    && message.content.every(part => part.type === "text") && learningMessageText(message).trim()));
  if (!stopped.size) return captures;
  const stoppedBySource = new Map<string, { message: AgentMessage; learner: string; text: string }>();
  let learner: string | undefined;
  const sourceOriginals = originals.map((message, index) => {
    const id = learningMessageId(message, index);
    if (message.role === "user" || message.role === "user-with-attachments") learner = id;
    else if (learner && message.role === "assistant" && stopped.has(message)) {
      const normalized = { ...message, content: message.content.filter(part => part.type !== "text" || part.text.length > 0) };
      stoppedBySource.set(id, { message, learner, text: learningMessageText(normalized) });
      return normalized;
    }
    return message;
  });
  const sourceRows = native.map(message => ({ id: message.id, role: message.role,
    content: (message.role === "assistant" ? message.parts.slice(flueReplyPartStart(message.parts)) : message.parts)
      .filter(part => part.type !== "text" || part.text.length > 0),
    createdAt: message.role === "user" && typeof message.metadata?.timestamp === "number" ? new Date(message.metadata.timestamp) : undefined }));
  const sources = learningRowSourceIds(sourceRows, sourceOriginals);
  let learnerSources: readonly string[] = [];
  native.forEach((message, index) => {
    if (message.role === "user") { learnerSources = sources[index]!; return; }
    if (message.role !== "assistant") return;
    const text = learningMessageText(sourceRows[index]);
    if (!text.trim()) return;
    const matching = sources[index]!.flatMap(id => {
      const source = stoppedBySource.get(id);
      return source && learnerSources.includes(source.learner) && source.text === text ? [source.message] : [];
    });
    if (matching.length === 1) captures.set(message.id, matching[0]!);
  });
  return captures;
}

/** Local-only replies still follow the learner boundaries in the saved transcript. */
function localFlueReplies(messages: AgentMessage[], originals: AgentMessage[], speechEnabled: boolean): AgentMessage[] {
  const merge = (turn: AgentMessage[]) => mergeConsecutiveAssistantMessages(foldToolResults(filterSpeechMessages(turn, speechEnabled)));
  if (messages.length < 2) return merge(messages);
  const remaining = new Set(messages);
  const rows: AgentMessage[] = [];
  let turn: AgentMessage[] = [];
  for (const original of originals) {
    if ((original.role === "user" || original.role === "user-with-attachments") && turn.length) {
      rows.push(...merge(turn));
      turn = [];
    }
    if (remaining.delete(original)) turn.push(original);
  }
  return [...rows, ...merge(turn), ...merge([...remaining])];
}

/**
 * The saved message each reply's lessons belong to. A row's own id changes
 * between the visit that wrote it and the next one, and answers are kept under
 * this id. While a reply is being written, it is the id the reply will be saved with.
 */
function lessonSourceIds(
  rows: readonly ThreadMessageLike[],
  sourceIds: readonly string[][],
  originals: readonly AgentMessage[],
  streaming: AgentMessage | undefined,
  isRunning: boolean,
): (string | undefined)[] {
  const written = originals.map((message, index) => ({ id: learningMessageId(message, index), role: message.role, text: learningMessageText(message) }));
  const choose = (candidates: typeof written) => (candidates.find(source => source.text.includes("openui")) ?? candidates.find(source => source.text))?.id;
  const claimed = new Set(sourceIds.flat());
  const last = rows.length - 1;
  return rows.map((row, index) => {
    if (row.role !== "assistant") return undefined;
    const own = written.filter(source => sourceIds[index]?.includes(source.id));
    if (isRunning && index === last) {
      const turnStart = written.findLastIndex(source => source.role !== "assistant" && source.role !== "toolResult") + 1;
      own.push(...written.slice(turnStart).filter(source => source.role === "assistant" && !claimed.has(source.id)));
      if (streaming?.role === "assistant") own.push({ id: learningMessageId(streaming, originals.length), role: "assistant", text: learningMessageText(streaming) });
    }
    return choose(own);
  });
}

/**
 * Thread rows for assistant-ui. Without native Flue history the legacy agent
 * messages are projected directly; otherwise legacy, native and local messages
 * are merged by time.
 */
export function projectThreadMessages(
  agent: FlueConversation | null,
  messages: AgentMessage[],
  isRunning: boolean,
  speechEnabled: boolean,
  provider: string | undefined,
): ThreadMessageLike[] {
  const native = agent?.getSnapshot().conversation;
  const decorate = (rows: ThreadMessageLike[], nativeMessages?: readonly KeatingFlueConversationMessage[]): ThreadMessageLike[] => {
    const originals = agent?.context.messages ?? messages;
    // Cards are only for display. Learning sources still refer to the original raw text.
    const nativeParts = new Map(nativeMessages?.map(message => [message.id, message.keatingLearnerText ?? message.parts] as const));
    const sourceRows = rows.map(row => {
      const parts = row.id ? nativeParts.get(row.id) : undefined;
      return parts ? { ...row, content: parts } : row;
    });
    const sourceIds = learningRowSourceIds(sourceRows, originals);
    const timestamps = new Map(originals.flatMap((message, index) =>
      "timestamp" in message && typeof message.timestamp === "number" ? [[learningMessageId(message, index), message.timestamp] as const] : []));
    const nativeOrigins = nativeRowOrigins(rows, originals);
    const lessonMessageIds = lessonSourceIds(rows, sourceIds, originals, isRunning ? agent?.context.streamingMessage : undefined, isRunning);
    return rows.map((row, index) => {
      const origins = nativeOrigins.size && Array.isArray(row.content) ? row.content.flatMap(part => {
        if (part.type !== "tool-call" || part.toolName !== "interactive_page") return [];
        const source = nativeOrigins.get(part.toolCallId);
        return source ? [[part.toolCallId, source]] : [];
      }) : [];
      const historicalFailure = row.status?.type === "incomplete" && (isRunning || index < rows.length - 1);
      const retryUnavailable = historicalFailure || (row.metadata?.custom?.keatingRetryable === true && !prepareMessagesForRetry(originals));
      return { ...row, metadata: { ...row.metadata, custom: {
        ...row.metadata?.custom, keatingLearningSourceIds: sourceIds[index],
        ...(lessonMessageIds[index] ? { keatingLessonMessageId: lessonMessageIds[index] } : {}), ...(origins.length ? { keatingNativeOrigins: origins } : {}),
        ...(historicalFailure ? { keatingFailedLastTurn: false } : {}),
        ...(retryUnavailable ? { keatingRetryable: false } : {}),
        keatingDiagnosticTimestamps: sourceIds[index]?.flatMap(id => {
          const timestamp = timestamps.get(id);
          return timestamp === undefined ? [] : [timestamp];
        }),
      } } };
    });
  };
  if (!native || !agent) return decorate(messages.map((message, index) => toAssistantMessage(message, index, messages.length, isRunning, provider)));
  const legacyMessages = agent.legacyMessages;
  const legacy = mergeConsecutiveAssistantMessages(foldToolResults(filterSpeechMessages(legacyMessages, speechEnabled)));
  const originals = agent.context.messages;
  const messagesAfterLegacy = agent.messagesAfterLegacy;
  let localMessages = agent.localMessages;
  // Native history has no visible assistant row for a failure before text.
  // Restore that saved notice even after a subsequent turn has succeeded.
  if (native.settlements?.some(item => item.outcome === "failed" || item.outcome === "aborted")) {
    const savedReply = originals.at(-1);
    const latest = native.settlements.at(-1)?.outcome;
    const restoredFailures = messagesAfterLegacy.filter(message =>
      message.role === "assistant" && ["error", "aborted"].includes(message.stopReason) && !localMessages.includes(message)
      && !learnerTurnFailedBeforeSubmission(message)
      && (message === savedReply ? !isRunning && (latest === "failed" || latest === "aborted")
        : !learningMessageText(message).trim()));
    if (restoredFailures.length) localMessages = [...localMessages, ...restoredFailures];
  }
  const localError = localMessages.some(message => message.role === "assistant" && ["error", "aborted"].includes(message.stopReason));
  const { messages: visibleNative, hasFailedSubmissions } = visibleFlueMessages(native, localError);
  // Restored older failures still annotate their matching native text rows.
  // An earlier incomplete reply must not turn into a finished answer on reload.
  const failureCandidates = hasFailedSubmissions
    ? [...localMessages, ...messagesAfterLegacy] : localMessages;
  const nativeStops = capturedStoppedReplies(visibleNative, failureCandidates, agent.context.messages);
  const captured = new Set(nativeStops.values());
  const local = localFlueReplies(captured.size ? localMessages.filter(message => !captured.has(message)) : localMessages, originals, speechEnabled);
  // Native history replaces the legacy projection, but preparation and
  // provider latency still need the same immediate assistant activity cue.
  const pendingStatus = messages.at(-1) as (AgentMessage & { __keatingPrefillStatus?: boolean }) | undefined;
  if (pendingStatus?.__keatingPrefillStatus) local.push(pendingStatus);
  const totalMessages = legacy.length + visibleNative.length + local.length;
  const at = (row: ThreadMessageLike) => row.createdAt?.getTime() ?? 0;
  // Native user rows borrow local timestamps by index, so sorting by them can
  // lift a learner turn above earlier replies. Place by Flue's capture time.
  const nativeRows = visibleNative.map(message => {
    const row = flueThreadMessage(message, isRunning);
    const captured = message.timestamp ? Date.parse(message.timestamp) : NaN;
    return { row, time: Number.isFinite(captured) ? captured : at(row) };
  });
  const rows = [
    ...legacy.map((message, index) => toAssistantMessage(message, index, totalMessages, false, provider)),
    ...interleaveLocalRows(
      nativeRows,
      local.map((message, index) => toAssistantMessage(message, legacy.length + visibleNative.length + index, totalMessages, false, provider)),
      at,
    ),
  ];
  if (!nativeStops.size) return decorate(rows, visibleNative);
  return decorate(rows.map((row, index) => {
    const original = row.id && nativeStops.get(row.id);
    if (!original) return row;
    const stoppedRow = toAssistantMessage(original, index, rows.length, false, provider);
    return { ...row, status: stoppedRow.status, metadata: { ...row.metadata, custom: {
      ...row.metadata?.custom, ...stoppedRow.metadata?.custom,
    } } };
  }), visibleNative);
}

function AssistantThread({
  agent,
  callbacks,
  teachingAdjustment,
  version,
  speechEnabled,
  responseComparison,
  initialPrompts,
  emptyStateTitle,
  emptyStateDescription,
  pendingPrompt,
  studyGames,
}: {
  agent: FlueConversation | null;
  callbacks: ChatPanelSetupCallbacks;
  teachingAdjustment?: TeachingAdjustmentController | null;
  version: number;
  speechEnabled: boolean;
  responseComparison?: ReactNode;
  initialPrompts?: readonly StarterPrompt[];
  emptyStateTitle?: string;
  emptyStateDescription?: string;
  pendingPrompt?: string;
  studyGames?: boolean;
}) {
  const posthog = usePostHog();
  const [uiSettings, setUiSettings] = useState(() => loadKeatingUiSettings());
  const [localVersion, setLocalVersion] = useState(0);
  const [composerHasUrl, setComposerHasUrl] = useState(false);
  const [voiceComposerOpen, setVoiceComposerOpen] = useState(false);
  const [micRecording, setMicRecording] = useState(false);
  const [dismissedQuizId, setDismissedQuizId] = useState<string | null>(null);
  const hasGoogleKey = useGoogleKeyForUrls(composerHasUrl);
  const isRunning = agent?.getSnapshot().running ?? false;
  const reader = useContext(ReaderContext);
  const gameSession = callbacks.sessionId ?? agent?.sessionId;
  useEffect(() => {
    if (!studyGames) return;
    let stopped = false;
    let stop: (() => void) | undefined;
    void import("../keating/habits/store").then(({ startHabitsEvidence }) => {
      if (!stopped) stop = startHabitsEvidence(gameSession);
    }).catch(() => { /* The activity sheet surfaces unavailable local storage. */ });
    return () => { stopped = true; stop?.(); };
  }, [studyGames, gameSession]);
  const { viewport, followNextQuestion } = useQuestionViewport(agent?.sessionId, isRunning);
  const loadingStep = useLoadingStep(isRunning);
  const draftStatus = useSyncExternalStore(subscribeTeachingDraftStatus,
    () => getTeachingDraftStatus(agent?.sessionId), () => null);
  const draftActive = teachingDraftIsActive(draftStatus);
  const currentThinkingLevel =
    agent?.context.thinkingLevel ?? callbacks.thinkingLevel ?? "medium";
  const [selectedThinkingLevel, setSelectedThinkingLevel] =
    useState<ThinkingLevel>(currentThinkingLevel);
  useEffect(() => {
    setSelectedThinkingLevel(currentThinkingLevel);
  }, [currentThinkingLevel]);
  const preserveLiveConversation = useCallback(
    async (turns: LiveTranscriptTurn[], board: LiveBoardCard[] = []) => {
      if (!agent || (turns.length === 0 && board.length === 0)) return;
      const messages = messagesFromLiveTranscript(agent, turns, board);
      if (messages.length === 0) return;
      agent.context.messages.push(...messages);
      setLocalVersion((current) => current + 1);
      await callbacks.onLocalMessagesChanged?.();
    },
    [agent, callbacks],
  );
  const handleThinkingLevelChange = useCallback(
    (level: ThinkingLevel) => {
      setSelectedThinkingLevel(level);
      callbacks.onThinkingLevelChange?.(level);
    },
    [callbacks],
  );
  const messages = useMemo(() => {
    const visibleMessages = visibleAgentMessages(agent, speechEnabled);
    const lastMessage = visibleMessages.at(-1) as any;
    if (agent && isRunning && !(draftActive && uiSettings.showDeveloperDetails) && lastMessage?.role === "user") {
      return [...visibleMessages, makePrefillStatusMessage(agent, loadingStep, (lastMessage.timestamp ?? 0) + 1)];
    }
    return visibleMessages;
  }, [agent, version, localVersion, speechEnabled, isRunning, loadingStep, draftActive, uiSettings.showDeveloperDetails]);
  const activeQuestion = useMemo(
    () => extractActiveQuestion(messages),
    [messages],
  );
  const activeQuiz = useMemo(() => extractActiveQuiz(messages), [messages]);
  const visibleActiveQuiz =
    activeQuiz && activeQuiz.slug !== dismissedQuizId ? activeQuiz : null;
  const components = MESSAGE_PART_COMPONENTS;
  const messagePartOptions = useMemo<MessagePartOptions>(
    () => ({
      showToolUi: uiSettings.showDeveloperDetails && uiSettings.showToolUi,
      showRawErrors: uiSettings.showDeveloperDetails && uiSettings.showRawErrors,
      showReasoning: uiSettings.showDeveloperDetails && uiSettings.showReasoning,
      autoExpandReasoning: uiSettings.autoExpandReasoning,
      onImageGenerationModelSelect: callbacks.onImageGenerationModelSelect,
    }),
    [
      uiSettings.showDeveloperDetails,
      uiSettings.showToolUi,
      uiSettings.showRawErrors,
      uiSettings.showReasoning,
      uiSettings.autoExpandReasoning,
      callbacks.onImageGenerationModelSelect,
    ],
  );
  const modelRef = useRef(agent?.context.model);
  if (agent) modelRef.current = agent.context.model;

  const threadMessages = useMemo(
    () => withThreadSession(projectThreadMessages(agent, messages, isRunning, speechEnabled, modelRef.current?.provider), agent?.sessionId),
    [agent, version, localVersion, messages, isRunning, speechEnabled],
  );
  const sentFrom = useRef<{ top: number; previous: string | undefined } | null>(null);
  const locallyStartedSession = useRef<string | null>(null);
  const lastUserId = [...threadMessages].reverse().find(message => message.role === "user")?.id;
  useEffect(() => {
    const from = sentFrom.current;
    if (!from || from.previous === lastUserId) return;
    sentFrom.current = null;
    const bubbles = viewport.current?.querySelectorAll<HTMLElement>(".you-bubble");
    const bubble = bubbles?.[bubbles.length - 1];
    if (!bubble || !motionAllowed()) return;
    const lift = Math.max(10, Math.min(100, from.top - bubble.getBoundingClientRect().top));
    const animation = animate(bubble, { y: [lift, 0], opacity: [.65, 1] }, SPRING);
    return () => animation.stop();
  }, [lastUserId, viewport]);
  useEffect(() => {
    sentFrom.current = null;
    const root = viewport.current;
    if (!root || !motionAllowed()) return;
    const shell = root.closest(".chat-page-shell");
    const rail = shell?.querySelector<HTMLElement>(".session-panel");
    const replies = root.querySelectorAll<HTMLElement>(".keating-bubble");
    const reply = replies[replies.length - 1];
    const chips = root.querySelector<HTMLElement>(".ch-study");
    const composer = root.querySelector<HTMLElement>(".composer-root");
    const animations = [
      rail && animate(rail, { x: [-8, 0] }, { duration: .2, ease: EASE }),
      reply && animate(reply, { y: [8, 0], opacity: [.75, 1] }, { duration: .22, delay: .07, ease: EASE }),
      chips && animate(chips, { y: [5, 0], opacity: [.7, 1] }, { duration: .2, delay: .13, ease: EASE }),
      composer && animate(composer, { y: [12, 0] }, { ...SPRING, delay: .17 }),
    ];
    return () => animations.forEach(animation => animation?.stop());
  }, [callbacks.sessionId, viewport]);
  const mascotState = chatMascotState({ messages: threadMessages, running: isRunning, recording: micRecording });
  const convertMessage = useCallback((message: ThreadMessageLike) => message, []);

  const onCancel = useCallback(async () => {
    posthog.capture("message_cancelled", {});
    clearPendingChatTurn(callbacks.sessionId);
    agent?.cancel();
  }, [agent, posthog, callbacks.sessionId]);

  const [quizGrades, setQuizGrades] = useState<
    Record<string, QuizQuestionGrade[]>
  >({});
  const quizGradesContextValue = useMemo<QuizGradesContextValue>(
    () => ({
      grades: quizGrades,
      applyGrades: (resultId, grades) =>
        setQuizGrades((prev) => ({ ...prev, [resultId]: grades })),
    }),
    [quizGrades],
  );

  // An empty chat starts at its top. A jump to the end that a short chat before it
  // had no use for would still be carried out here; pressing the page calls it off.
  const isEmpty = messages.length === 0;
  useLayoutEffect(() => {
    if (!isEmpty || !viewport.current) return;
    viewport.current.dispatchEvent(new Event("pointerdown"));
    viewport.current.scrollTop = 0;
  }, [isEmpty, callbacks.sessionId, viewport]);

  // Learner submissions (quiz results, question answers, remediation/reframe
  // requests, OpenUI responses) can fire mid-reply, where onNew refuses them.
  // They are retained for this session and delivered once it is idle.
  const { onNew, sendText, submitLearnerTurn, handleOpenUIAction } = useLearnerDelivery({
    agent,
    callbacks,
    isRunning,
    onLocalMessagesShown: () => setLocalVersion((current) => current + 1),
    onSendStarted: () => {
      locallyStartedSession.current = callbacks.sessionId ?? null;
      const composer = viewport.current?.querySelector(".composer-root");
      if (composer && motionAllowed()) sentFrom.current = { top: composer.getBoundingClientRect().top, previous: lastUserId };
      followNextQuestion();
      setComposerHasUrl(false);
    },
  });
  useQuizConversationEvents({ agent, submitLearnerTurn });
  // "Plan around this" on a learner message sends their request in this chat.
  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ sessionId?: string; text?: string }>).detail;
      if (!detail?.text || detail.sessionId !== callbacks.sessionId) return;
      submitLearnerTurn(detail.text);
    };
    window.addEventListener(PLAN_AROUND_CONSTRAINT_EVENT, handler);
    return () => window.removeEventListener(PLAN_AROUND_CONSTRAINT_EVENT, handler);
  }, [callbacks.sessionId, submitLearnerTurn]);

  // A typed answer to the open question card is submitted through the card;
  // everything else is ordinary chat. Sends wait for an earlier check in turn.
  const [checkingTypedAnswer, setCheckingTypedAnswer] = useState(false);
  const typedAnswerQueue = useRef<Promise<unknown>>(Promise.resolve());
  const sendFromComposer = useCallback(async (message: AppendMessage) => {
    const turn = typedAnswerQueue.current.then(async () => {
      setCheckingTypedAnswer(true);
      try {
        const routed = await answerOpenCardFromComposer({
          sessionId: callbacks.sessionId, message, messages: agent?.context.isStreaming ? undefined : agent?.context.messages,
          storage: quizGradeStorage,
        });
        if (routed === "submitted") return;
      } finally { setCheckingTypedAnswer(false); }
      await sendWithDraftQuotes(callbacks.sessionId, message, onNew);
    });
    typedAnswerQueue.current = turn.catch(() => undefined);
    await turn;
  }, [callbacks.sessionId, agent, onNew]);
  const sendWhenOpen = useEarlySends(agent, isRunning, sendFromComposer);
  const storeAdapter = useMemo(
    () => ({
      messages: threadMessages,
      isRunning,
      convertMessage,
      onNew: sendWhenOpen,
      onCancel,
      adapters: {
        attachments: keatingAttachmentAdapter,
      },
    }),
    [threadMessages, isRunning, convertMessage, sendWhenOpen, onCancel],
  );

  const runtime = useExternalStoreRuntime<ThreadMessageLike>(storeAdapter);

  const selectedProvider = modelRef.current?.provider;
  const usingGoogleModel = selectedProvider === "google";

  useEffect(() => {
    if (!loadKeatingUiSettings().showDeveloperDetails) clearTeachingDraftContents();
    return subscribeKeatingUiSettings(settings => {
      if (!settings.showDeveloperDetails) clearTeachingDraftContents();
      setUiSettings(settings);
    });
  }, []);


  const threadMessageProps = useMemo<ThreadMessageProps>(
    () => ({
      components,
      profileImage: uiSettings.userProfileImage,
      teachingAdjustment,
      selectedProvider,
      onFork: callbacks.onFork,
      onModelSelect: callbacks.onModelSelect,
      onRetry: callbacks.onRetry,
    }),
    [components, uiSettings.userProfileImage, teachingAdjustment, selectedProvider, callbacks.onFork, callbacks.onModelSelect, callbacks.onRetry],
  );

  const [seated, setSeated] = useState(false);
  const [cardsHost, setCardsHost] = useState<HTMLDivElement | null>(null);
  const [studyActionsHost, setStudyActionsHost] = useState<HTMLSpanElement | null>(null);
  const last = reader ? messages.at(-1) : undefined;
  const lastDraft = reader && [...messages].reverse().find(message => message.role === "user");
  const footer = (
    <ThreadPrimitive.ViewportFooter
      className={cx("ch-footer", css({
        position: "sticky",
        bottom: 0,
        minWidth: 0,
        // Keep text and controls on one stable semantic surface.
        // A translucent footer let the decorative glow and scrolled
        // content change contrast underneath the helper row.
        backgroundColor: "var(--background)",
        paddingTop: "0.75rem",
        paddingBottom: "1rem",
        sm: { paddingBottom: "1.5rem" },
      }))}
    >
      <AuiIf condition={state => !state.thread.isEmpty}><LatestReplyControl key={callbacks.sessionId} viewport={viewport} /></AuiIf>
      {reader?.footer?.({
        session: callbacks.sessionId ?? agent?.sessionId,
        reply: last?.role === "assistant" ? textFromContent(last.content.filter(part => part.type === "text")) : "",
        draft: lastDraft?.role === "user" ? textFromContent(lastDraft.content) : "",
        failed: last?.role === "assistant" && (last.stopReason === "error" || !!last.errorMessage),
        busy: !agent || isRunning,
        send: sendText,
      })}
      {responseComparison}
      <ActiveInteractionPanels
        visibleActiveQuiz={visibleActiveQuiz}
        activeQuestion={activeQuestion}
        onDismissQuiz={setDismissedQuizId}
      />
      <ChatMascotMenu
        onSeatedChange={setSeated}
        state={mascotState}
        busy={isRunning || micRecording}
        studyActionsHost={studyActionsHost}
        games={studyGames ? () => ({
          sessionId: gameSession,
          lesson: habitLesson(agent?.context.messages ?? []),
          model: agent?.context.model,
        }) : undefined}
      />
      <ThreadComposer
        studyActionsRef={studyGames ? setStudyActionsHost : undefined}
        pendingPrompt={pendingPrompt}
        composerHasUrl={composerHasUrl}
        onComposerHasUrlChange={setComposerHasUrl}
        hasGoogleKey={hasGoogleKey}
        groundingEnabled={uiSettings.webSearch === "auto"}
        usingGoogleModel={usingGoogleModel}
        callbacks={callbacks}
        thinkingLevel={selectedThinkingLevel}
        thinkingModel={agent?.context.model}
        onThinkingLevelChange={handleThinkingLevelChange}
        manualReasoning={!!reader || uiSettings.manualReasoning}
        isRunning={isRunning}
        voiceComposerOpen={voiceComposerOpen}
        onVoiceComposerOpenChange={setVoiceComposerOpen}
        onMicRecordingChange={setMicRecording}
        onConversationComplete={preserveLiveConversation}
        checkingTypedAnswer={checkingTypedAnswer}
        onNextQuestion={() => { void sendText(NEXT_QUESTION_PROMPT); }}
      />
    </ThreadPrimitive.ViewportFooter>
  );
  return (
    <AuthErrorContext.Provider
      value={callbacks.onAuthError ?? (() => Promise.resolve(false))}
    >
      <QuizGradesContext.Provider value={quizGradesContextValue}>
		<OpenUISessionScopeContext.Provider value={callbacks.sessionId}>
		<LearningReferenceScope.Provider value={callbacks.sessionId}>
			<KeatingOpenUIActionProvider onAction={handleOpenUIAction}>
          <ActiveDraftStatus.Provider value={draftStatus}>
          <DeveloperChatDetails.Provider value={uiSettings.showDeveloperDetails}>
          <AssistantRuntimeProvider runtime={runtime}>
            <CursorBusySignal />
            <ThreadPrimitive.Root
              data-chat-thread=""
              className={css({
                display: "flex",
                height: "100%",
                minHeight: 0,
                flexDirection: "column",
                backgroundColor: "var(--background)",
                color: "var(--foreground)",
              })}
            >
              <ThreadPrimitive.Viewport
                turnAnchor="top"
                autoScroll={false}
                scrollToBottomOnInitialize={locallyStartedSession.current !== callbacks.sessionId}
                scrollToBottomOnRunStart={false}
                ref={viewport}
                className={css({
                  // The containing block for everything inside the thread. Without it, the visually hidden
                  // status spans in each reply are placed against the page, make the document taller than
                  // the window, and anything that scrolls a lesson into view drags the whole shell with it.
                  position: "relative",
                  display: "flex",
                  minHeight: 0,
                  flex: 1,
                  flexDirection: "column",
                  overflowY: "auto",
                  overflowX: "hidden",
                  overflowAnchor: "none",
                  paddingInline: "0.75rem",
                  // No bottom padding here: the sticky footer carries it, so the thread cannot show through a
                  // strip under the composer while it scrolls.
                  paddingTop: "1rem",
                  sm: { paddingInline: "1rem", paddingTop: "1.5rem" },
                })}
              >
                <div
                  className={cx("ch-thread-column", css({
                    display: "flex",
                    flex: 1,
                    flexDirection: "column",
                  }))}
                >
                  <AuiIf condition={(state) => state.thread.isEmpty}>
                    {reader?.controls}
                    <SuggestedPrompts seated={seated} cardsHost={cardsHost}
                      model={agent?.context.model ?? null}
                      initialPrompts={initialPrompts}
                      heading={emptyStateTitle}
                      description={emptyStateDescription}
                      onSelect={(text, context) => {
                        posthog.capture("suggested_prompt_clicked", {
                          prompt_label: context.label,
                          prompt_domain: context.domain,
                          prompt_position: context.position,
                          prompt_origin:
                            context.domain === "tailored"
                              ? "tailored"
                              : "starter",
                          model: agent
                            ? `${agent.context.model.provider}/${agent.context.model.id}`
                            : "unavailable",
                          provider:
                            agent?.context.model.provider ?? "unavailable",
                        });
                        sendText(text);
                      }}
                    />
                  </AuiIf>
                  <SnippetDiscussionProvider><MessagePartOptionsContext.Provider value={messagePartOptions}><ThreadMessagePropsContext.Provider value={threadMessageProps}>
                    <ThreadPrimitive.Messages components={THREAD_COMPONENTS} />
                  </ThreadMessagePropsContext.Provider></MessagePartOptionsContext.Provider></SnippetDiscussionProvider>
                  {agent && <DraftReviewStatus sessionId={agent.sessionId} status={draftStatus}
                    showDeveloperDetails={uiSettings.showDeveloperDetails}
                    onReconnectSearch={draftStatus?.searchFailure && callbacks.onAuthError
                      ? () => { void callbacks.onAuthError?.("notorganic"); } : undefined} />}
                </div>
                {footer}
                <AuiIf condition={state => state.thread.isEmpty}><div className="ch-empty-cards" ref={setCardsHost} /></AuiIf>
              </ThreadPrimitive.Viewport>
            </ThreadPrimitive.Root>
          </AssistantRuntimeProvider>
          </DeveloperChatDetails.Provider>
          </ActiveDraftStatus.Provider>
			</KeatingOpenUIActionProvider>
		</LearningReferenceScope.Provider>
		</OpenUISessionScopeContext.Provider>
      </QuizGradesContext.Provider>
    </AuthErrorContext.Provider>
  );
}



/** The open quiz and question form above the composer; submissions go out as window events. */
function ActiveInteractionPanels({
  visibleActiveQuiz,
  activeQuestion,
  onDismissQuiz,
}: {
  visibleActiveQuiz: Quiz | null;
  activeQuestion: ReturnType<typeof extractActiveQuestion>;
  onDismissQuiz: (slug: string) => void;
}) {
  return (
    <>
      {visibleActiveQuiz && (
        <div
          className={css({
            marginInline: "auto",
            marginBottom: "0.375rem",
            width: "100%",
            maxWidth: "56rem",
            overflowX: "hidden",
            maxHeight: "min(55dvh, 30rem)",
            overflowY: "auto",
            overscrollBehavior: "contain",
            paddingInline: "0.375rem",
            sm: {
              marginBottom: "0.5rem",
              maxHeight: "none",
              overflowY: "visible",
              paddingInline: 0,
            },
          })}
        >
          <QuizSessionPanel
            quiz={visibleActiveQuiz}
            onSubmit={(result) => {
              window.dispatchEvent(
                new CustomEvent("keating:quiz-submitted", {
                  detail: quizSubmittedDetail(visibleActiveQuiz, result),
                }),
              );
            }}
            onDismiss={() => {
              onDismissQuiz(visibleActiveQuiz.slug);
            }}
          />
        </div>
      )}
      {activeQuestion && (
        <div
          className={css({
            marginInline: "auto",
            marginBottom: "0.375rem",
            width: "100%",
            maxWidth: "56rem",
            overflowX: "hidden",
            paddingInline: "0.375rem",
            sm: { marginBottom: "0.5rem", paddingInline: 0 },
          })}
        >
          <QuestionRenderer
            data={activeQuestion}
            onSubmit={(answers) => {
              window.dispatchEvent(
                new CustomEvent("keating:question-answered", {
                  detail: { answers, topic: activeQuestion.topic },
                }),
              );
            }}
          />
        </div>
      )}
    </>
  );
}

function LatestReplyControl({ viewport }: { viewport: { current: HTMLDivElement | null } }) {
  const [away, setAway] = useState(false);
  const [unread, setUnread] = useState(false);
  const pill = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!unread || !pill.current || !motionAllowed()) return;
    const animation = animate(pill.current, { y: [6, 0], scale: [.93, 1], opacity: [0, 1] },
      { ...SPRING, delay: .12 });
    return () => animation.stop();
  }, [unread]);
  useEffect(() => {
    const el = viewport.current;
    if (!el) return;
    let reading = false;
    const measure = () => {
      reading = el.scrollHeight - el.scrollTop - el.clientHeight > 4;
      setAway(reading);
      if (!reading) setUnread(false);
    };
    // Mutations arrive per streamed token and per committed subtree. Reading layout in the observer forced a
    // synchronous layout each time; one read per frame sees the same final state without forcing it.
    let frame = 0;
    let pending: MutationRecord[] = [];
    const check = () => {
      frame = 0;
      const records = pending;
      pending = [];
      measure();
      if (!reading) return;
      const reply = el.querySelectorAll(".keating-bubble");
      const latest = reply[reply.length - 1];
      if (!latest || latest.getBoundingClientRect().bottom <= (el.lastElementChild?.getBoundingClientRect().top ?? el.getBoundingClientRect().bottom)) return;
      if (records.some(record => latest.contains(record.target) || Array.from(record.addedNodes).some(node => node.contains(latest)))) setUnread(true);
    };
    const observer = new MutationObserver(records => {
      pending.push(...records);
      if (!frame) frame = requestAnimationFrame(check);
    });
    observer.observe(el, { childList: true, characterData: true, subtree: true });
    const resize = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    resize?.observe(el);
    if (el.firstElementChild) resize?.observe(el.firstElementChild);
    measure();
    el.addEventListener("scroll", measure, { passive: true });
    return () => { observer.disconnect(); cancelAnimationFrame(frame); resize?.disconnect(); el.removeEventListener("scroll", measure); };
  }, [viewport]);
  if (!away) return null;
  return <div className="ch-latest" data-unread={unread || undefined}>
    <button ref={pill} type="button" onClick={() => viewport.current?.scrollTo({ top: viewport.current.scrollHeight, behavior: "instant" })}>
      <KeatingGlyph name="down" />{unread ? "New reply below" : "Jump to latest"}
    </button>
  </div>;
}

/** The message composer: attachments, actions menu, voice control, input and send/stop. */
function sendSparks(button: HTMLElement) {
  if (!motionAllowed()) return;
  const rect = button.getBoundingClientRect();
  for (let i = 0; i < 8; i++) {
    const pixel = document.createElement("i");
    pixel.className = "ch-spark";
    pixel.setAttribute("aria-hidden", "true");
    pixel.style.left = `${rect.left + rect.width / 2}px`;
    pixel.style.top = `${rect.top + rect.height / 2}px`;
    document.body.append(pixel);
    const angle = -Math.PI / 2 + (Math.random() - .5) * 2.2;
    const distance = 18 + Math.random() * 26;
    animate(pixel, { x: Math.cos(angle) * distance, y: Math.sin(angle) * distance, opacity: 0, scale: .4 },
      { duration: .5, ease: EASE }).then(() => pixel.remove());
  }
}

/** Composer thinking level: the levels the current model accepts, with the level that will really be used. */
function ThinkingLevelSelect({ model, level, disabled, onChange }: {
  model?: Model<Api> | null; level: ThinkingLevel; disabled: boolean; onChange: (level: ThinkingLevel) => void;
}) {
  const options = supportedThinkingOptions(model);
  const unsupported = !!model && !model.reasoning;
  const value = effectiveThinkingLevel(model, level);
  const title = unsupported ? `${model.name} has no thinking step` : "Thinking level";
  return <label className="ch-reason" data-glyph-host title={title} data-unsupported={unsupported ? "" : undefined}>
    <KeatingGlyph name="bulb" size={13} /><span className="ch-reason__label" aria-hidden="true">Thinking</span>
    <select aria-label={unsupported ? "Thinking level, not available for this model" : "Thinking level"} disabled={disabled || unsupported} value={value}
      onChange={event => onChange(event.target.value as ThinkingLevel)}>
      {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select>
  </label>;
}

const NO_TIMESTAMPS: readonly number[] = [];

function ThreadComposer({
  studyActionsRef,
  pendingPrompt,
  composerHasUrl,
  onComposerHasUrlChange,
  hasGoogleKey,
  groundingEnabled,
  usingGoogleModel,
  callbacks,
  thinkingLevel,
  thinkingModel,
  onThinkingLevelChange,
  isRunning,
  voiceComposerOpen,
  onVoiceComposerOpenChange,
  onMicRecordingChange,
  onConversationComplete,
  manualReasoning = false,
  checkingTypedAnswer = false,
  onNextQuestion,
}: {
  /** A typed message is being checked against the open question card. */
  checkingTypedAnswer?: boolean;
  /** Ask for the next question after a feedback-only reply. */
  onNextQuestion?: () => void;
  /** Jev chooses thinking per turn unless the learner opted into the Reasoning control. */
  manualReasoning?: boolean;
  studyActionsRef?: (node: HTMLSpanElement | null) => void;
  pendingPrompt?: string;
  composerHasUrl: boolean;
  onComposerHasUrlChange: (hasUrl: boolean) => void;
  hasGoogleKey: boolean | null;
  groundingEnabled: boolean;
  usingGoogleModel: boolean;
  callbacks: ChatPanelSetupCallbacks;
  thinkingLevel: ThinkingLevel;
  /** Current chat model: only the thinking levels it accepts are offered. */
  thinkingModel?: Model<Api> | null;
  onThinkingLevelChange: (level: ThinkingLevel) => void;
  isRunning: boolean;
  voiceComposerOpen: boolean;
  onVoiceComposerOpenChange: (open: boolean) => void;
  onMicRecordingChange: (recording: boolean) => void;
  onConversationComplete: (turns: LiveTranscriptTurn[], board: LiveBoardCard[]) => void | Promise<void>;
}) {
  const composer = useAui().composer;
  const input = useRef<HTMLTextAreaElement>(null);
  const [attachmentPreparationCancelled, setAttachmentPreparationCancelled] = useState(false);
  const questionTipId = useId();
  const lastMessage = useAuiState(({ thread }) => thread.messages.at(-1));
  return (
    <>
      <AuiIf condition={state => !state.thread.isEmpty}><div className="ch-study">
        <NextQuestionChip sessionId={callbacks.sessionId} running={isRunning} onNext={onNextQuestion}
          timestamps={lastMessage?.role === "assistant" ? receiptTimestamps(lastMessage) : NO_TIMESTAMPS} />
        {[
          ["Explain another way", "Explain the current topic another way, with a concrete example."],
          ["Quiz me", "Quiz me on the current topic, one question at a time."],
          ["Make flashcards", "Make flashcards to help me review the current topic."],
        ].map(([label, prompt]) => <Chip as="button" key={label} onClick={() => {
          const draft = composer.getState().text;
          composer.setText(draft.trim() ? `${draft}\n\n${prompt}` : prompt);
          input.current?.focus();
          if (!draft && input.current && motionAllowed()) {
            animate(input.current, { clipPath: ["inset(0 100% 0 0)", "inset(0 0% 0 0)"] },
              { duration: .24, ease: EASE });
          }
        }}>{label}</Chip>)}
        {studyActionsRef && <span className="ch-study-activities" ref={studyActionsRef} />}
        {checkingTypedAnswer && <span role="status" className="lesson-status" data-tone="none">Checking your answer against the question…</span>}
      </div></AuiIf>
      <QuestionFeedbackScope>
      <ComposerPrimitive.Root
        data-composer-field={voiceComposerOpen ? undefined : ""}
        className={cx(
          "composer-root",
          css({
            marginInline: "auto",
            display: "flex",
            width: "100%",
            maxWidth: "56rem",
            flexDirection: "column",
            gap: "0.375rem",
            borderRadius: "0.5rem",
            border: "1px solid var(--border)",
            backgroundColor: "var(--background)",
            padding: "0.375rem",
            boxShadow: "var(--shadow-card)",
            sm: { width: "100%", gap: "0.5rem", padding: "0.5rem" },
          }),
        )}
      >
        <ComposerPrefill text={pendingPrompt} />
        <QuoteSelectionControl sessionId={callbacks.sessionId} />
        <QuoteComposerPreview sessionId={callbacks.sessionId} />
        <WebGroundingHint
          hasUrl={composerHasUrl}
          hasGoogleKey={hasGoogleKey}
          groundingEnabled={groundingEnabled}
          usingGoogleModel={usingGoogleModel}
        />
        <ComposerPrimitive.Attachments>
          {({ attachment }) => (
            <ComposerAttachmentChip attachment={attachment} />
          )}
        </ComposerPrimitive.Attachments>
        {attachmentPreparationCancelled && <p role="status" className="lesson-status">Attachment preparation cancelled. Your draft is ready to send again.</p>}
          {voiceComposerOpen ? null : (
            <ComposerPrimitive.Input ref={input} cancelOnEscape={false}
              className={css({
                maxHeight: "10rem",
                minHeight: "2rem",
                minWidth: 0,
                flex: 1,
                resize: "none",
                width: "100%",
                backgroundColor: "transparent",
                paddingInline: "0.25rem",
                paddingBlock: "0.375rem",
                fontSize: "0.875rem",
                lineHeight: "1.25rem",
                color: "var(--foreground)",
                outline: "none",
                _placeholder: { color: "var(--muted-foreground)" },
                sm: {
                  minHeight: "2.25rem",
                  paddingBlock: "0.5rem",
                },
              })}
              placeholder="Message Keating"
              rows={1}
              onKeyDown={event => {
                if (event.defaultPrevented || event.nativeEvent.isComposing) return;
                if (event.key === "Enter" && attachmentPreparationCancelled) setAttachmentPreparationCancelled(false);
                if (event.key !== "Escape") return;
                const { canCancel, submission } = composer.getState();
                if (!canCancel) return;
                event.preventDefault();
                composer.cancel();
                if (submission?.attachments.some(attachment => attachment.file && fileIsPdf(attachment.file))) {
                  setAttachmentPreparationCancelled(true);
                }
              }}
              onChange={(event) =>
                onComposerHasUrlChange(
                  URL_IN_TEXT_PATTERN.test(
                    event.currentTarget.value,
                  ),
                )
              }
            />
          )}
        {voiceComposerOpen ? null : <QuestionFeedbackTip id={questionTipId} />}
        <div className="ch-toolbar">
          <ComposerPrimitive.AddAttachment className={cx(composerIconButtonClass, "ch-attach")} aria-label="Attach files" title="Attach files"><KeatingGlyph name="clip" /></ComposerPrimitive.AddAttachment>
          <SpeechComposerControl
            expanded={voiceComposerOpen}
            onExpandedChange={onVoiceComposerOpenChange}
            onRecordingChange={onMicRecordingChange}
            onConversationComplete={onConversationComplete}
            onRequestCredential={callbacks.onApiKeyRequired}
          />
          <span className="ch-spacer" />
          {voiceComposerOpen ? null : <QuestionFeedbackCues tipId={questionTipId} />}
          {manualReasoning ? <ThinkingLevelSelect model={thinkingModel} level={thinkingLevel} disabled={isRunning} onChange={onThinkingLevelChange} /> : null}
          {/* Only show Send OR Cancel — never both */}
          {isRunning ? (
            <ComposerPrimitive.Cancel
              aria-label="Stop generating"
              title="Stop generating"
              className={cx(composerIconButtonClass, pulseClass, "ch-stop")}
            >
              <KeatingGlyph name="stop"
                size={15}
              />
            </ComposerPrimitive.Cancel>
          ) : voiceComposerOpen ? null : (
            <ComposerPrimitive.Send
              onClick={event => {
                if (attachmentPreparationCancelled) setAttachmentPreparationCancelled(false);
                sendSparks(event.currentTarget);
              }}
              aria-label="Send message"
              title="Send message"
              className={cx(composerIconButtonClass, "ch-send")}
            >
              <KeatingGlyph name="send"
                size={15}
              />
            </ComposerPrimitive.Send>
          )}
        </div>
      </ComposerPrimitive.Root>
      </QuestionFeedbackScope>
      <ChatStorageLine.Consumer>{line => line}</ChatStorageLine.Consumer>
      <ChatSaveTrouble />
      <div
        className={cx(
          "composer-hint",
          css({
            marginInline: "auto",
            display: "flex",
            width: "100%",
            maxWidth: "56rem",
            justifyContent: "space-between",
            gap: "0.75rem",
            paddingInline: "0.25rem",
            paddingTop: "0.375rem",
          }),
        )}
      >
        <span className="composer-hint__motto">
          keating won&apos;t give you the answer —{" "}
          <span className="ok">that&apos;s the point</span>
        </span>
        <span
          className={css({
            display: "none",
            sm: { display: "inline" },
          })}
        >
          enter to send // shift+enter for newline
        </span>
      </div>
    </>
  );
}

// toLocaleTimeString([], options) builds a formatter on every call; one per message added up on each switch.
const messageTimeFormat = new Intl.DateTimeFormat([], { hour: "2-digit", minute: "2-digit" });

/** When a message was written. Undefined while that is not known, such as for a reply that is still coming in. */
function useMessageTimestamp(): number | undefined {
  const timestamp = useAuiState(({ message }) => {
    const metadata = message.metadata.custom;
    return metadata?.timestamp ?? (metadata?.keatingDiagnosticTimestamps as number[] | undefined)?.at(-1);
  });
  return typeof timestamp === "number" && Number.isFinite(timestamp) ? timestamp : undefined;
}

function MessageTime() {
  const timestamp = useMessageTimestamp();
  if (timestamp === undefined) return null;
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return null;
  return <time dateTime={date.toISOString()}>{messageTimeFormat.format(date)}</time>;
}

type ThreadMessageProps = {
  components: MessagePartComponents;
  profileImage?: string | null;
  teachingAdjustment?: TeachingAdjustmentController | null;
  selectedProvider?: string;
  onFork?: (forkPoint?: number) => void | Promise<void>;
  onModelSelect?: () => void;
  onRetry?: () => void | Promise<void>;
};
const ThreadMessagePropsContext = createContext<ThreadMessageProps | null>(null);

// assistant-ui renders these as component types. They must keep one identity: a per-render closure (the
// previous useCallback form) made React remount every message whenever a prop such as the provider or a
// callback changed, re-parsing the whole transcript on each session switch. Changing props arrive by context.
// Each row carries the session it was projected for, and the message is keyed by it, so per-message state
// (feedback, open panels) starts fresh in another chat even when a fork reuses the same message ids. The key
// lives on the row rather than on the list because assistant-ui hands a remounted list the previous session's
// rows for one commit, which would render the old transcript twice.
function withThreadSession(rows: ThreadMessageLike[], sessionId: string | undefined): ThreadMessageLike[] {
  if (!sessionId) return rows;
  return rows.map(row => ({ ...row, metadata: { ...row.metadata, custom: { ...row.metadata?.custom, keatingThreadSessionId: sessionId } } }));
}
function useThreadSessionKey() {
  return useAuiState(({ message }) => message.metadata.custom?.keatingThreadSessionId as string | undefined);
}
function ThreadUserMessage() {
  const props = useContext(ThreadMessagePropsContext)!;
  return <UserMessage key={useThreadSessionKey()} components={props.components} profileImage={props.profileImage} />;
}
function ThreadAssistantMessage() {
  const props = useContext(ThreadMessagePropsContext)!;
  return <AssistantMessage key={useThreadSessionKey()} components={props.components} teachingAdjustment={props.teachingAdjustment}
    selectedProvider={props.selectedProvider} onFork={props.onFork} onModelSelect={props.onModelSelect} onRetry={props.onRetry} />;
}
const THREAD_COMPONENTS = { UserMessage: ThreadUserMessage, AssistantMessage: ThreadAssistantMessage };

function UserMessage({
  components,
  profileImage,
}: {
  components: MessagePartComponents;
  profileImage?: string | null;
}) {
  const sessionId = useContext(OpenUISessionScopeContext);
  const sourceIds = useAuiState(({ message }) => message.metadata.custom?.keatingLearningSourceIds as string[] | undefined);
  const diagnosticTimestamps = useAuiState(({ message }) => message.metadata.custom?.keatingDiagnosticTimestamps as number[] | undefined);
  const ownText = useAuiState(({ message }) => message.content.filter(part => part.type === "text").map(part => part.type === "text" ? part.text : "").join("\n\n"));
  const provenance = useAuiState(({ message }) => message.metadata.custom?.keatingPrivateFork);
  if (isPrivateForkContextMessage({ keatingPrivateFork: provenance })) {
    return (
      <MessagePrimitive.Root
        data-learning-session-id={sessionId}
        data-learning-message-ids={JSON.stringify(sourceIds ?? [])}
        tabIndex={-1}
        className={css({ marginInline: "auto", marginBottom: "1rem", width: "100%", maxWidth: "56rem" })}
      >
        <ImportedPrivateForkContext
          provenance={provenance}
          content={ownText}
          copyAction={ownText ? <CopyButton text={ownText} label="Copy imported context" variant="ghost" /> : null}
        />
      </MessagePrimitive.Root>
    );
  }
  return (
    <MessagePrimitive.Root
      data-learning-session-id={sessionId}
      data-learning-message-ids={JSON.stringify(sourceIds ?? [])}
      tabIndex={-1}
      className={css({
        marginInline: "auto",
        marginBottom: "1rem",
        display: "flex",
        width: "100%",
        maxWidth: "56rem",
        // Mobile: let the user message span the full chat width instead of the
        // narrow right-aligned "reply" bubble, so text uses the available space.
        // Desktop (sm+): keep the classic right-aligned reply bubble.
        justifyContent: "stretch",
        sm: { justifyContent: "flex-end" },
      })}
    >
      <div
        className={css({
          display: "flex",
          // Full width on mobile; constrained reply bubble on sm+.
          width: "100%",
          maxWidth: "100%",
          flexDirection: "row-reverse",
          gap: 0,
          paddingInline: 0,
          fontSize: "0.6875rem",
          color: "var(--foreground)",
          sm: {
            width: "auto",
            maxWidth: "82%",
            gap: "0.75rem",
            paddingInline: "0.25rem",
            fontSize: "0.875rem",
          },
        })}
      >
        <div
          className={cx(
            "chat-avatar chat-avatar-you",
            css({
              display: "none",
              marginTop: "0.125rem",
              sm: { display: "flex" },
            }),
          )}
        >
          {profileImage ? (
            <img src={profileImage} alt="You" />
          ) : (
            <KeatingGlyph name="person"
              className={css({ width: "1rem", height: "1rem", flexShrink: 0 })}
            />
          )}
        </div>
        <div
          className={cx("you-column", css({
            display: "flex",
            minWidth: 0,
            // Grow to fill the row on mobile so the bubble/text spans the width;
            // shrink back to content width and right-align on sm+.
            flex: 1,
            flexDirection: "column",
            alignItems: "stretch",
            sm: { flex: "initial", alignItems: "flex-end" },
          }))}
        >
          <div className="msg-meta">
            <b>YOU</b> <MessageTime />
            {ownText && <CopyButton text={passageQuoteDisplayText(ownText)} label="Copy your message" variant="ghost" />}
          </div>
          <div
            className={cx(
              "you-bubble",
              css({
                userSelect: "text",
                whiteSpace: "pre-wrap",
                lineHeight: "1.125rem",
                fontFamily: "var(--font-ui)",
                sm: { lineHeight: "1.5rem" },
              }),
            )}
          >
            <MessagePrimitive.Content components={components} />
          </div>
          <LearningSourcePassage sessionId={sessionId} sourceIds={sourceIds ?? []} />
          <MessageDiagnostics role="learner" sessionId={sessionId} sourceIds={sourceIds} timestamps={diagnosticTimestamps} />
          <ConstraintPlanChips sessionId={sessionId} messageIds={sourceIds ?? []} messageText={ownText} />
        </div>
      </div>
    </MessagePrimitive.Root>
  );
}

function FeedbackModal({
  open,
  type,
  onClose,
  onSubmit,
}: {
  open: boolean;
  type: "up" | "down";
  onClose: () => void;
  onSubmit: (type: "up" | "down", comment: string) => void;
}) {
  const [comment, setComment] = useState("");

  useEffect(() => {
    if (open) setComment("");
  }, [open]);

  if (!open) return null;

  return (
    <div
      className={css({
        position: "fixed",
        inset: 0,
        zIndex: 50,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: "rgb(0 0 0 / 0.5)",
        paddingInline: "1rem",
        backdropFilter: "blur(4px)",
      })}
      onClick={onClose}
    >
      <div
        className={css({
          width: "100%",
          maxWidth: "28rem",
          borderRadius: "0.5rem",
          border: "1px solid var(--border)",
          backgroundColor: "var(--background)",
          padding: "1.25rem",
          boxShadow:
            "0 10px 15px -3px rgb(0 0 0 / 0.1), 0 4px 6px -4px rgb(0 0 0 / 0.1)",
        })}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className={css({
            marginBottom: "0.75rem",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
          })}
        >
          <h3
            className={css({
              fontSize: "0.875rem",
              fontWeight: 600,
              color: "var(--foreground)",
            })}
          >
            {type === "up" ? "What was helpful?" : "What could be improved?"}
          </h3>
          <button
            type="button"
            className={cx(
              iconButtonClass,
              css({ width: "1.75rem", height: "1.75rem" }),
            )}
            onClick={onClose}
            aria-label="Close"
          >
            <KeatingGlyph name="x" size={14} />
          </button>
        </div>
        <textarea
          className={css({
            width: "100%",
            resize: "none",
            borderRadius: "0.375rem",
            border: "1px solid var(--border)",
            backgroundColor:
              "color-mix(in srgb, var(--muted) 30%, transparent)",
            paddingInline: "0.75rem",
            paddingBlock: "0.5rem",
            fontSize: "0.875rem",
            color: "var(--foreground)",
            outline: "none",
            _placeholder: { color: "var(--muted-foreground)" },
          })}
          rows={4}
          placeholder="Optional comment…"
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          autoFocus
        />
        <div
          className={css({
            marginTop: "0.75rem",
            display: "flex",
            justifyContent: "flex-end",
            gap: "0.5rem",
          })}
        >
          <button
            type="button"
            className={cx(
              dialogButtonClass,
              css({
                height: "2rem",
                color: "var(--muted-foreground)",
                _hover: {
                  backgroundColor: "var(--accent)",
                  color: "var(--accent-foreground)",
                },
              }),
            )}
            onClick={onClose}
          >
            Skip
          </button>
          <button
            type="button"
            className={cx(
              dialogButtonClass,
              css({
                height: "2rem",
                borderColor: "transparent",
                backgroundColor: "var(--primary)",
                color: "var(--primary-foreground)",
                _hover: {
                  backgroundColor:
                    "color-mix(in srgb, var(--primary) 90%, transparent)",
                },
              }),
            )}
            onClick={() => onSubmit(type, comment)}
          >
            Submit
          </button>
        </div>
      </div>
    </div>
  );
}

/** Result of the post-release claim check: found sources, and a quiet badge when a claim had none. */
function ClaimCheckNote({ sessionId, sourceIds, alreadyUnverified }: { sessionId?: string; sourceIds?: string[]; alreadyUnverified: boolean }) {
  const check = useSyncExternalStore(subscribeClaimChecks, () => getClaimCheck(sessionId, sourceIds), () => null);
  if (!check) return null;
  return (
    <>
      {check.sources.length > 0 && <WebSearchCitations sites={check.sources.map(source => ({ url: source.url, title: source.title }))} />}
      {check.status === "unsupported" && !alreadyUnverified && <UnverifiedBadge tip={unsourcedClaimTip(check.unsupported)} />}
    </>
  );
}

function AssistantMessage({
  components,
  teachingAdjustment,
  selectedProvider,
  onFork,
  onModelSelect,
  onRetry,
}: {
  components: MessagePartComponents;
  teachingAdjustment?: TeachingAdjustmentController | null;
  selectedProvider?: string;
  onFork?: (forkPoint?: number) => void | Promise<void>;
  onModelSelect?: () => void;
  onRetry?: () => void | Promise<void>;
}) {
  const [feedback, setFeedback] = useState<"up" | "down" | null>(null);
  const [feedbackModalOpen, setFeedbackModalOpen] = useState(false);
  const [feedbackType, setFeedbackType] = useState<"up" | "down">("up");
  const onAuthError = useContext(AuthErrorContext);
  const developerMode = useContext(DeveloperChatDetails);
  const learningSessionId = useContext(OpenUISessionScopeContext);
  const learningSourceIds = useAuiState(({ message }) => message.metadata.custom?.keatingLearningSourceIds as string[] | undefined);
  const diagnosticTimestamps = useAuiState(({ message }) => message.metadata.custom?.keatingDiagnosticTimestamps as number[] | undefined);
  const searchStepCovered = useSearchStepCovered(developerMode ? undefined : learningSessionId);
  const diagnosticRoot = useRef<HTMLDivElement>(null);
  const textPartCount = useAuiState(({ message }) => message.content.filter(part => part.type === "text").length);
  const diagnosticSourceId = learningSourceIds?.length === 1 ? learningSourceIds[0] : undefined;
  useEffect(() => {
    if (diagnosticRoot.current && learningSessionId && diagnosticSourceId && textPartCount > 0) {
      return observeOpenUIRenderedRow(diagnosticRoot.current, learningSessionId, [diagnosticSourceId], textPartCount);
    }
  }, [learningSessionId, diagnosticSourceId, textPartCount]);
  const authError = useAuiState(
    ({ message }) =>
      message.metadata.custom?.keatingAuthError as AuthErrorEntry | undefined,
  );
  const canRetry = useAuiState(
    ({ message }) => message.metadata.custom?.keatingRetryable === true,
  );
  const storedFailure = useAuiState(({ message }) => message.metadata.custom?.keatingLlmFailure as LlmErrorDetails | undefined);
  const incompleteReason = useAuiState(({ message }) => message.status?.type === "incomplete" ? message.status.reason : undefined);
  const isLastMessage = useAuiState(({ message }) => message.isLast);
  const llmFailure = storedFailure ?? (canRetry && incompleteReason
    ? classifyLlmError(incompleteReason === "cancelled" ? "Request aborted" : "Assistant response failed") : undefined);
  const provider = useAuiState(({ message }) => message.metadata.custom?.keatingProvider as string | undefined);
  const failureMessage = useAuiState(({ message }) => message.metadata.custom?.keatingFailureMessage as string | undefined);
  const failedLastTurn = useAuiState(({ message }) => message.metadata.custom?.keatingFailedLastTurn === true);
  const hostedFailure = provider === "notorganic" && llmFailure ? readHostedFailure(failureMessage) : undefined;
  const outputLimit = draftFailureReachedOutputLimit(failureMessage);
  const explainingSavedGrade = failureMessage?.startsWith(SAVED_GRADE_EXPLANATION_NOTICE) === true;
  const confirmHostedEmail = hostedFailure?.code === "email_not_verified";
  const reconnectHostedAccount = hostedFailure?.code === "verification_unknown" || hostedFailure?.code === "verification_proof_missing";
  const creditFailure = provider === "notorganic" && !hostedFailure && llmFailure?.category === "billing";
  const retryAttempts = useAuiState(
    ({ message }) =>
      message.metadata.custom?.keatingRetryAttempts as number | undefined,
  );
  const retryExhausted = useAuiState(
    ({ message }) => message.metadata.custom?.keatingRetryExhausted === true,
  );
  const isPrefillStatus = useAuiState(
    ({ message }) => message.metadata.custom?.keatingPrefillStatus === true,
  );
  // The message id is `assistant-${index}-${timestamp}` (see toAssistantMessage).
  // The trailing timestamp is the stable handle we use to fork at this turn.
  const messageId = useAuiState(({ message }) => message.id);
  const messageText = useAuiState(({ message }) =>
    (message.content as Array<{ type: string; text?: string }>)
      .filter((part) => part.type === "text")
      .map((part) => part.text ?? "")
      .join("\n\n"),
  );
  useEffect(() => {
    if (learningSessionId && diagnosticSourceId && textPartCount === 1 && diagnosticRoot.current) {
      return registerQuestionSourceRow(learningSessionId, diagnosticRoot.current, diagnosticSourceId, messageId, messageText);
    }
  }, [learningSessionId, diagnosticSourceId, textPartCount, messageId, messageText]);
  const copyText = stripOpenUIPrograms(
    stripQuizTags(
      stripGeneratedImageTags(
        stripQuestionTags(stripGoalTags(stripArtifactLinks(messageText))),
      ),
    ),
  ).trim();
  const createdAt = useAuiState(({ message }) => message.createdAt);
  const handleFork = () => {
    const ts = createdAt?.getTime() ?? Number(messageId.slice(messageId.lastIndexOf("-") + 1));
    onFork?.(Number.isFinite(ts) ? ts : undefined);
  };
  const handleFeedbackClick = (type: "up" | "down") => {
    setFeedbackType(type);
    setFeedbackModalOpen(true);
  };

  const handleFeedbackSubmit = (type: "up" | "down", comment: string) => {
    setFeedback(type);
    setFeedbackModalOpen(false);
    try {
      window.dispatchEvent(
        new CustomEvent("keating:message-feedback", {
          detail: {
            type,
            comment,
            messageId,
            messageText: copyText,
            messageCreatedAt:
              Number(messageId.slice(messageId.lastIndexOf("-") + 1)) ||
              undefined,
          },
        }),
      );
    } catch {
      /* noop */
    }
  };

  const live = useAuiState(({ thread, message }) => message.isLast && thread.isRunning);
  const draftStatus = useContext(ActiveDraftStatus);
  const progress = live && !developerMode ? <TurnProgressCard status={draftStatus} prefill={isPrefillStatus ? messageText : undefined} /> : null;
  const retry = canRetry && isLastMessage ? onRetry : undefined;
  const chooseModel = llmFailure?.category !== "aborted" ? onModelSelect : undefined;
  const diagnostics = developerMode && llmFailure ? diagnosticsSummaryForFailure(llmFailure) : undefined;
  if (isPrefillStatus || searchStepCovered) {
    return <MessagePrimitive.Root>
      {isPrefillStatus && developerMode ? <KeatingThinkingIndicator status={messageText} /> : progress}
    </MessagePrimitive.Root>;
  }

  return (
    <>
      <MessagePrimitive.Root
        ref={diagnosticRoot}
        data-learning-session-id={learningSessionId}
        data-learning-message-ids={JSON.stringify(learningSourceIds ?? [])}
        tabIndex={-1}
        className={css({
          marginInline: "auto",
          marginBottom: "1rem",
          display: "flex",
          width: "100%",
          maxWidth: "56rem",
          justifyContent: "flex-start",
          _hover: { "& [data-fork-action]": { opacity: 1 } },
        })}
      >
        <div
          className={css({
            display: "flex",
            width: "100%",
            gap: 0,
            paddingInline: 0,
            fontSize: "0.875rem",
            color: "var(--foreground)",
            sm: { gap: "0.75rem", paddingInline: "0.25rem" },
          })}
        >
          <div className={css({ minWidth: 0, flex: 1, lineHeight: "1.5rem" })}>
            {progress ?? (<div className="msg-meta">
              <b>KEATING</b> <MessageTime />
            </div>)}
            <div
              className={cx("keating-bubble", foregroundTextClass)}
              {...(!isPrefillStatus && !llmFailure ? {
                "data-quote-source-kind": "message",
                "data-quote-source-id": learningSourceIds?.[0] ?? messageId,
                "data-quote-source-label": "Keating's reply",
              } : {})}
            >
              {!creditFailure && <>
                <RetryTurnContext.Provider value={isLastMessage ? onRetry ?? null : null}>
                  <MessagePrimitive.Content components={components} />
                </RetryTurnContext.Provider>
                <div data-quote-exclude=""><MessageSearchCitations /></div>
              </>}
            </div>
            <LearningSourcePassage sessionId={learningSessionId} sourceIds={learningSourceIds ?? []} />
            <ClaimCheckNote sessionId={learningSessionId} sourceIds={learningSourceIds} alreadyUnverified={parseReviewNotice(messageText)?.kind === "unverified"} />
            {creditFailure && failedLastTurn ? <NotOrganicCreditRecovery
              onRetry={onRetry} onModelSelect={onModelSelect} details={failureMessage}
              diagnostics={diagnostics && <ErrorDiagnosticsActions summary={diagnostics} />}
            /> : hostedFailure ? <FailedResponseRecovery
              title={confirmHostedEmail ? hostedFailure.message : hostedFailure.wallet ? "Not Organic wallet needs attention"
                : reconnectHostedAccount ? "Let’s reconnect"
                : hostedFailure.code === "request_failed" ? "Not Organic request failed" : "Keating’s model provider is unavailable"}
              recovery={[
                confirmHostedEmail ? "Follow the confirmation link from Not Organic, then return to Keating." : hostedFailure.message,
                hostedFailure.supportId ? `Support reference ${hostedFailure.supportId}.` : "",
              ].filter(Boolean).join(" ")}
              onRetry={confirmHostedEmail || reconnectHostedAccount ? undefined : retry}
              accountAction={(confirmHostedEmail || reconnectHostedAccount) && failedLastTurn
                ? { label: confirmHostedEmail ? "Open Not Organic email recovery" : "Sign in again",
                  run: () => { void onAuthError("notorganic"); } }
                : hostedFailure.wallet && failedLastTurn ? { label: "View Not Organic account",
                  run: () => window.dispatchEvent(new CustomEvent("keating:open-settings", { detail: "models-account" })) } : undefined}
              diagnosticsSummary={diagnostics}
            /> : authError ? <ProviderAuthRecovery selectedProvider={selectedProvider} failedProvider={authError.provider}
              recovery={llmFailure?.recovery} onRecover={onAuthError} secondaryActions={<>
                {retry && <RetryResponseButton onRetry={retry} />}
                {chooseModel && <RecoveryButton size="sm" onClick={chooseModel}>Choose model</RecoveryButton>}
              </>} diagnostics={diagnostics && <ErrorDiagnosticsActions summary={diagnostics} />}
            /> : llmFailure ? <FailedResponseRecovery title={outputLimit ? TUTOR_OUTPUT_LIMIT_NOTICE : undefined}
              recovery={creditFailure ? "This response paused because credits were unavailable."
                : outputLimit && explainingSavedGrade ? SAVED_GRADE_EXPLANATION_NOTICE
                  : developerMode || !retry ? llmFailure.recovery : undefined}
              onRetry={retry} onModelSelect={outputLimit ? undefined : chooseModel} preferModel={llmFailure.category === "model-unavailable"}
              diagnosticsSummary={diagnostics}
            /> : null}
            {developerMode && llmFailure && retryAttempts && retryAttempts > 1 && (
              <p
                className={css({
                  marginTop: "0.5rem",
                  fontSize: "0.75rem",
                  color: "var(--muted-foreground)",
                })}
                role="status"
              >
                {retryExhausted
                  ? `Automatic recovery stopped after ${retryAttempts} attempts.`
                  : `Keating made ${retryAttempts} recovery attempts before preserving this error.`}
              </p>
            )}
            <div className="ch-actions">
              {copyText && (
                <CopyButton
                  variant="ghost"
                  text={copyText}
                  label="Copy message"
                />
              )}
              {copyText && !llmFailure && <QuoteMessageButton sessionId={learningSessionId} />}
              <button
                type="button"
                className={cx(
                  messageActionButtonClass,
                  feedback === "up"
                    ? css({
                        backgroundColor:
                          "color-mix(in srgb, var(--primary) 20%, transparent)",
                        color: "var(--primary)",
                      })
                    : "",
                )}
                title="Helpful"
                onClick={() => handleFeedbackClick("up")}
                aria-pressed={feedback === "up"}
              >
                <KeatingGlyph name="up" size={13} />
              </button>
              <button
                type="button"
                className={cx(
                  messageActionButtonClass,
                  feedback === "down"
                    ? css({
                        backgroundColor:
                          "color-mix(in srgb, var(--destructive) 20%, transparent)",
                        color: "var(--destructive)",
                      })
                    : "",
                )}
                title="Not helpful"
                onClick={() => handleFeedbackClick("down")}
                aria-pressed={feedback === "down"}
              >
                <KeatingGlyph name="dn" size={13} />
              </button>
              {onFork && (
                <button
                  type="button"
                  data-fork-action
                  className={cx(
                    messageActionButtonClass,

                  )}
                  title="Fork session from here"
                  onClick={handleFork}
                  aria-label="Fork session from here"
                >
                  <KeatingGlyph name="fork" size={13} />
                </button>
              )}
              {!creditFailure && !developerMode && <TurnProcessSummary sessionId={learningSessionId} />}
            <MessageDiagnostics role="tutor" sessionId={learningSessionId} sourceIds={learningSourceIds}
              timestamps={diagnosticTimestamps} teachingAdjustment={teachingAdjustment} />
            </div>
          </div>
        </div>
      </MessagePrimitive.Root>
      <FeedbackModal
        open={feedbackModalOpen}
        type={feedbackType}
        onClose={() => setFeedbackModalOpen(false)}
        onSubmit={handleFeedbackSubmit}
      />
    </>
  );
}

function KeatingThinkingIndicator({ status }: { status: string }) {
  return (
    <div
      role="status"
      aria-live="polite"
      className={css({
        marginInline: "auto",
        marginBottom: "1rem",
        display: "flex",
        width: "100%",
        maxWidth: "56rem",
        alignItems: "center",
        gap: "0.75rem",
        color: "var(--muted-foreground)",
      })}
    >
      <div className={css({ minWidth: 0 })}>
        <div
          className={css({
            display: "flex",
            alignItems: "center",
            gap: "0.25rem",
            fontSize: "0.75rem",
            fontWeight: 600,
            color: "var(--foreground)",
          })}
        >
          Keating is thinking

        </div>
        <p
          className={css({
            marginTop: "0.125rem",
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            fontSize: "11px",
          })}
        >
          {status}
        </p>
      </div>
    </div>
  );
}

export const AssistantChatPanel = forwardRef<
  ChatPanelHandle,
  AssistantChatPanelProps
>(
  (
    {
      className,
      reader,
      teachingAdjustment,
      speechEnabled = false,
      responseComparison,
      initialPrompts,
      emptyStateTitle,
      emptyStateDescription,
      pendingPrompt,
      studyGames,
    },
    ref,
  ) => {
    const [agent, setAgentState] = useState<FlueConversation | null>(null);
    const [callbacks, setCallbacks] = useState<ChatPanelSetupCallbacks>({});
    const [version, setVersion] = useState(0);

    const refresh = useCallback(() => setVersion((current) => current + 1), []);

    useImperativeHandle(
      ref,
      () => ({
        async setConversation(nextAgent, nextCallbacks = {}) {
          setAgentState(nextAgent);
          setCallbacks(nextCallbacks);
          refresh();
        },
      }),
      [refresh],
    );

    return (
      <ReaderContext.Provider value={reader}>
      <div className={className} data-compact={reader ? "reader" : undefined}>
        <ConversationSubscription agent={agent} onChange={refresh} />
        <AssistantThread
          agent={agent}
          callbacks={callbacks}
          teachingAdjustment={teachingAdjustment}
          version={version}
          speechEnabled={speechEnabled}
          responseComparison={responseComparison}
          initialPrompts={initialPrompts}
          emptyStateTitle={emptyStateTitle}
          emptyStateDescription={emptyStateDescription}
          pendingPrompt={pendingPrompt}
          studyGames={studyGames}
        />
      </div>
      </ReaderContext.Provider>
    );
  },
);

AssistantChatPanel.displayName = "AssistantChatPanel";

// Test-only export for parser regressions around malformed reasoning tags from
// OpenAI-compatible providers.

function ConversationSubscription({
  agent,
  onChange,
}: {
  agent: FlueConversation | null;
  onChange: () => void;
}) {
  useEffect(() => {
    if (!agent) return undefined;
    const unsubscribe = agent.subscribe(() => onChange());
    onChange();
    return unsubscribe;
  }, [agent, onChange]);
  return null;
}
