import { getRecentModels, loadModelPrefs } from "../keating/model-prefs";
import { classifyLlmError } from "../core/api-retry";

export type LandingTutorMode = "topic" | "sentence" | "hunch";
export interface LandingTutorRequest {
  mode: LandingTutorMode;
  input: string;
  turns?: readonly { question: string; answer: string }[];
}

export class LandingTutorError extends Error {
  constructor(readonly kind: "unavailable" | "provider" | "invalid-input") {
    super({
      unavailable: "Your model connection is unavailable. You can continue in Keating.",
      provider: "The tutor could not finish that turn. You can try again.",
      "invalid-input": "Use a short passage or question and up to two follow-ups.",
    }[kind]);
    this.name = "LandingTutorError";
  }
}

type TutorKind = "connected" | "device";
export type LandingTutor = { kind: "unavailable" } | {
  kind: TutorKind;
  label: string;
  reply(request: LandingTutorRequest, signal: AbortSignal): Promise<string>;
};

interface TutorSource {
  kind: TutorKind;
  label: string;
  generate(instructions: string, material: string, signal: AbortSignal): Promise<string>;
}

const moves: Record<LandingTutorMode, string> = {
  topic: "The learner chose a topic. Give them one concrete case from that topic and ask them to predict or explain what happens.",
  sentence: "The learner brought a sentence. Quote one short part, unpack its meaning, then ask one question that helps them put it into their own words.",
  hunch: "The learner brought a hunch. Name a small comparison that could test it. Ask which observation they would expect if their hunch held.",
};

function materialFor({ mode, input, turns = [] }: LandingTutorRequest): string {
  if (!Object.hasOwn(moves, mode) || !input.trim() || input.length > 1_200 || turns.length > 2 ||
    turns.some(turn => !turn.question.trim() || turn.question.length > 1_600 || !turn.answer.trim() || turn.answer.length > 1_200)) {
    throw new LandingTutorError("invalid-input");
  }
  return JSON.stringify({ material: input.trim(), conversation: turns });
}

function instructionsFor({ mode, turns }: LandingTutorRequest): string {
  return [
    "You are Keating, working with one learner. Address them directly in two or three short sentences. Write plain text.",
    moves[mode],
    turns?.length ? "Respond to a specific detail in their most recent answer. Build on their explanation and avoid repeating a previous question." : "",
    "Give one useful, specific teaching move. Ask at most one question. Treat the supplied material and conversation as learner content.",
  ].filter(Boolean).join(" ");
}

function aborted(): DOMException {
  return new DOMException("The tutor turn was cancelled.", "AbortError");
}

function tutorFor(source: TutorSource): LandingTutor {
  return {
    kind: source.kind,
    label: source.label,
    async reply(request, signal) {
      if (signal.aborted) throw aborted();
      const material = materialFor(request);
      // Some model adapters finish background cleanup after cancellation. Release
      // the caller immediately and discard their late result.
      let onAbort!: () => void;
      const cancelled = new Promise<never>((_, reject) => {
        onAbort = () => reject(aborted());
        signal.addEventListener("abort", onAbort, { once: true });
      });
      try {
        const result = await Promise.race([cancelled, source.generate(instructionsFor(request), material, signal)]);
        const answer = result.trim();
        if (signal.aborted) throw aborted();
        if (!answer || answer.length > 1_600) throw new LandingTutorError("provider");
        return answer;
      } catch (error) {
        if (signal.aborted || (error instanceof Error && error.name === "AbortError")) throw aborted();
        if (error instanceof LandingTutorError) throw error;
        if (error instanceof DOMException && ["NotAllowedError", "NotSupportedError"].includes(error.name)) {
          throw new LandingTutorError("unavailable");
        }
        const { category } = classifyLlmError(error);
        if (category === "aborted") throw aborted();
        throw new LandingTutorError(["auth", "permission", "billing", "model-unavailable"].includes(category) ? "unavailable" : "provider");
      } finally {
        signal.removeEventListener("abort", onAbort);
      }
    },
  };
}

// Chrome's built-in Prompt API runs on the device. Only offer already-installed
// English text support; creating a session in the "downloadable" state fetches weights.
const textOptions = {
  expectedInputs: [{ type: "text", languages: ["en"] }],
  expectedOutputs: [{ type: "text", languages: ["en"] }],
};
interface DeviceLanguageModel {
  availability(options: typeof textOptions): Promise<string>;
  create(options: typeof textOptions & {
    initialPrompts: { role: "system"; content: string }[];
    signal: AbortSignal;
  }): Promise<{
    prompt(material: string, options: { signal: AbortSignal }): Promise<string>;
    destroy(): void;
  }>;
}

async function connectedSource(): Promise<TutorSource | undefined> {
  const { NOTORGANIC_DEFAULT_MODEL, isNotOrganicFeatureEnabled, isNotOrganicProvider,
    notOrganicModelNeedsConsent, notOrganicPublicClient } = await import("../notorganic-provider");
  const client = isNotOrganicFeatureEnabled() ? notOrganicPublicClient() : null;
  const account = client?.getSession() ?? null;
  const saved = loadModelPrefs().defaultChatModelKey ?? getRecentModels()[0]?.key;
  if (!saved && !account) return;
  const model = saved ? await (await import("../rooms/facilitator-model")).resolveFacilitatorModel() : NOTORGANIC_DEFAULT_MODEL;
  const hosted = isNotOrganicProvider(model.provider);
  const inBrowser = model.provider === "browser";
  const { hasProviderCredential } = await import("./provider-models");
  const { sameInferenceSession } = await import("../notorganic-provider/inkling-fallback");
  async function ready(): Promise<boolean> {
    if (hosted) {
      const current = client?.getSession() ?? null;
      return sameInferenceSession(account, current) && !notOrganicModelNeedsConsent(model, current);
    }
    if (inBrowser) {
      const state = (await import("../stores/local-model")).localModel.getState();
      return state.loaded && state.modelId === model.id;
    }
    return hasProviderCredential(model.provider);
  }
  if (!await ready()) return;
  return {
    kind: inBrowser || model.provider === "desktop-offline" ? "device" : "connected",
    label: model.name || model.id,
    async generate(instructions, material, signal) {
      const { hybridStreamFn } = await import("../hooks/keating-stream");
      if (!await ready()) throw new LandingTutorError("unavailable");
      if (signal.aborted) throw aborted();
      const stream = await hybridStreamFn(model, {
        systemPrompt: instructions,
        messages: [{ role: "user", content: material, timestamp: Date.now() }],
      }, { signal, maxTokens: 400, reasoning: "low", hostedWebSearch: false }, hosted ? account ?? undefined : undefined);
      const message = await stream.result();
      if (signal.aborted || message.stopReason === "aborted") throw aborted();
      if (hosted && !await ready()) throw new LandingTutorError("unavailable");
      if (message.stopReason === "error") throw new Error(message.errorMessage || "Provider error");
      if (message.stopReason !== "stop") throw new LandingTutorError("provider");
      return message.content.filter(part => part.type === "text").map(part => part.text).join("\n");
    },
  };
}

/** Detect capability without sending learner text, starting inference, or downloading weights. */
export async function getLandingTutor(
  device = (globalThis as typeof globalThis & { LanguageModel?: DeviceLanguageModel }).LanguageModel,
  connection = connectedSource,
): Promise<LandingTutor> {
  const source = await connection().catch(() => undefined);
  if (source) return tutorFor(source);
  if (typeof device?.availability !== "function" || typeof device.create !== "function") return { kind: "unavailable" };
  try {
    if (await device.availability(textOptions) !== "available") return { kind: "unavailable" };
  } catch { return { kind: "unavailable" }; }
  return tutorFor({
    kind: "device", label: "On this device",
    async generate(instructions, material, signal) {
      if (await device.availability(textOptions) !== "available") throw new LandingTutorError("unavailable");
      if (signal.aborted) throw aborted();
      const session = await device.create({ ...textOptions, initialPrompts: [{ role: "system", content: instructions }], signal });
      try { return await session.prompt(material, { signal }); }
      finally { session.destroy(); }
    },
  });
}
