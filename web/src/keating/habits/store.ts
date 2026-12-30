import type { StorageBackend, StorageTransaction } from "../../types";
import { preferenceKey as companionPreference, readMode } from "../../components/companion/CompanionSetting";
import { getAppStorage } from "../app-storage";
import { learningIntelligenceAccount } from "../learning-intelligence/account";
import { PROVIDER_CREDENTIALS_CHANGED_EVENT } from "../model-prefs";
import { DECLARED_PROFILE_CHANGED_EVENT, DECLARED_PROFILE_STORAGE_KEY, loadDeclaredProfile } from "../learner-profile-store";
import { STANDARD_KIT, STANDARD_LOOK, publishBotLook } from "./bot-look";
import type { HabitsCommand, HabitsDispatchResult, HabitsMode, HabitsSnapshot } from "./contracts";
import { collectQuestionEvidence, HABIT_EVIDENCE_EVENTS } from "./evidence";
import { admitPrivateStudy, applyHabitsCommand, createHabitsState, habitsCommandId, habitsSnapshot, isLookCommand, joinHabits, migrateHabitsState, reconcileHabits, type HabitsState, type PortableHabits, type PrivateStudyEvidence } from "./engine";

const STORE = "settings";
/** Names the store's keys, receipts included. The saved state carries its own schema version. */
const PREFIX = "keating:habits:v1:";
const HABITS_CHANGED = "keating:habits-changed";
const COMPANION_CHANGED = "keating:companion-mode-changed";
const SCOPE_ERROR = "The learner account changed. Open Habits again.";

interface HabitsDependencies {
  backend: () => StorageBackend;
  scope: () => string;
  now: () => number;
  seed: () => string;
  zone?: () => string;
  mode?: () => HabitsMode;
  gentleOnly?: () => boolean;
  /** Told how the bot looks, in the order the writes land. */
  publish?: typeof publishBotLook;
  evidence: (sessionId: string, since: number, now: number) => Promise<PrivateStudyEvidence[]>;
}

function safeId(value: string): boolean {
  return typeof value === "string" && value.length > 0 && value.length <= 256 && !/\p{Cc}/u.test(value);
}

function habitState(value: unknown): HabitsState {
  const state = migrateHabitsState(value);
  if (!state || !Number.isSafeInteger(state.startedAt) || !Number.isSafeInteger(state.checkedAt)
      || !Number.isSafeInteger(state.activityFloor) || typeof state.zone !== "string" || typeof state.seed !== "string"
      || !state.actual || !state.condition || !state.inventory || !state.quests || !state.pity
      || !Array.isArray(state.crates) || !Array.isArray(state.keepsakes) || !Array.isArray(state.bridges)
      || !Array.isArray(state.rescued) || !Array.isArray(state.rest)) {
    throw new Error("Saved Habits data is unavailable.");
  }
  return state;
}

/** Writes settle their receipt in the same transaction as their rewards. */
export class HabitsRepository {
  constructor(private readonly options: HabitsDependencies) {}

  private requireScope(scope: string) {
    if (scope !== this.options.scope()) throw new Error(SCOPE_ERROR);
  }

  private view(state: HabitsState, scope: string) {
    return habitsSnapshot(state, scope, this.options.gentleOnly?.());
  }

  private async update<T>(
    scope: string,
    mode: HabitsMode,
    operation: (state: HabitsState, tx: StorageTransaction, key: string) => Promise<T>,
  ): Promise<T> {
    const key = PREFIX + encodeURIComponent(scope);
    const { result, look, equippedKit } = await this.options.backend().transaction([STORE], "readwrite", async tx => {
      this.requireScope(scope);
      const saved = await tx.get<unknown>(STORE, key);
      this.requireScope(scope);
      const now = this.options.now();
      const currentMode = this.options.mode?.() ?? mode;
      const state = saved === null ? createHabitsState(now, currentMode, this.options.seed(), this.options.zone?.()) : habitState(saved);
      reconcileHabits(state, now, currentMode);
      const result = await operation(state, tx, key);
      this.requireScope(scope);
      await tx.set(STORE, key, state);
      return { result, look: state.look, equippedKit: state.equippedKit };
    });
    this.requireScope(scope);
    this.options.publish?.(look, equippedKit);
    return result;
  }

  /** Publishes the saved look for a surface that has no other use for Habits. It writes nothing. */
  async peek(): Promise<void> {
    const scope = this.options.scope();
    const saved = await this.options.backend().get<unknown>(STORE, PREFIX + encodeURIComponent(scope));
    if (scope !== this.options.scope()) return;
    const { look, equippedKit } = saved === null ? { look: STANDARD_LOOK, equippedKit: STANDARD_KIT } : habitState(saved);
    this.options.publish?.(look, equippedKit);
  }

  /** The bot with what it earned, owns and wears, for a file the learner keeps. Null when nothing is saved yet. */
  async pack(): Promise<PortableHabits | null> {
    const saved = await this.options.backend().get<unknown>(STORE, PREFIX + encodeURIComponent(this.options.scope()));
    if (saved === null) return null;
    const { seed: _seed, ...bot } = habitState(saved);
    return bot;
  }

  /** Gives the bot here what it earned on another device, as `pack` wrote it there. Returns a way back. */
  async unpack(mode: HabitsMode, value: unknown): Promise<() => Promise<void>> {
    const other = habitState({ ...Object(value), seed: "" });
    const scope = this.options.scope();
    const key = PREFIX + encodeURIComponent(scope);
    const before = await this.options.backend().get<unknown>(STORE, key);
    const receipts: string[] = [];
    await this.update(scope, mode, async (state, tx) => {
      for (const crate of other.crates) {
        // A crate has the id of the answer that earned it. Its receipt says that it was here before, opened or not.
        const receiptKey = `${key}:receipt:${encodeURIComponent(crate.id)}`;
        if (!safeId(crate.id) || await tx.get(STORE, receiptKey) !== null) continue;
        await tx.set(STORE, receiptKey, { accepted: true });
        receipts.push(receiptKey);
        state.crates.push(crate);
      }
      joinHabits(state, other);
    });
    return async () => {
      await this.options.backend().transaction([STORE], "readwrite", async tx => {
        for (const receiptKey of receipts) await tx.delete(STORE, receiptKey);
        if (before === null) await tx.delete(STORE, key);
        else await tx.set(STORE, key, before);
      });
      await this.peek();
    };
  }

  async read(mode: HabitsMode, sessionId?: string): Promise<HabitsSnapshot> {
    const scope = this.options.scope();
    const seed = await this.update(scope, mode, async state => ({
      view: this.view(state, scope), since: state.activityFloor, to: state.checkedAt, mode: state.mode,
    }));
    if (!sessionId || seed.mode === "off") return seed.view;
    const rows = await this.options.evidence(sessionId, seed.since, seed.to);
    this.requireScope(scope);
    if (!rows.length) return seed.view;
    return this.update(scope, mode, async (state, tx, key) => {
      for (const row of rows) {
        if (!safeId(row.id)) continue;
        const receiptKey = `${key}:receipt:${encodeURIComponent(row.id)}`;
        if (await tx.get(STORE, receiptKey) === null && admitPrivateStudy(state, row)) {
          await tx.set(STORE, receiptKey, { accepted: true });
        }
      }
      return this.view(state, scope);
    });
  }

  async dispatch(mode: HabitsMode, command: HabitsCommand): Promise<HabitsDispatchResult> {
    const scope = this.options.scope();
    if ("scope" in command && command.scope !== scope) throw new Error(SCOPE_ERROR);
    return this.update(scope, mode, async (state, tx, key) => {
      const id = habitsCommandId(command);
      const receiptKey = id && safeId(id) ? `${key}:receipt:${encodeURIComponent(id)}` : null;
      if (id !== null && receiptKey === null) {
        return { ...this.view(state, scope), accepted: false, outcome: "rejected" };
      }
      const previous = receiptKey ? await tx.get<{ accepted: boolean; command: string }>(STORE, receiptKey) : null;
      if (previous) {
        const same = previous.command === JSON.stringify(command);
        return { ...this.view(state, scope), accepted: same && previous.accepted, outcome: same ? "replayed" : "rejected" };
      }
      const news = state.lastResult;
      const accepted = applyHabitsCommand(state, command);
      if (receiptKey) {
        // Store the normalized grading envelope, never the learner's answer.
        await tx.set(STORE, receiptKey, { accepted, command: JSON.stringify(command) });
      }
      const view = this.view(state, scope);
      // A new hat is news only to whoever put it on. The line kept for the next visit is about study.
      if (isLookCommand(command)) state.lastResult = news;
      return { ...view, accepted, outcome: accepted ? "accepted" : "rejected" };
    });
  }
}

export function currentHabitsScope(): string {
  const scope = learningIntelligenceAccount().scope;
  return scope ? `account:${scope}` : "device";
}

const repository = new HabitsRepository({
  backend: () => getAppStorage().backend,
  scope: currentHabitsScope,
  now: Date.now,
  seed: () => crypto.randomUUID(),
  mode: readMode,
  gentleOnly: () => loadDeclaredProfile().ageBand === "under-13",
  publish: publishBotLook,
  evidence: collectQuestionEvidence,
});

/** Reads the current learner's saved look into `currentBotLook()`. See `subscribeBotLook`. */
export function peekBotLook(): Promise<void> {
  return repository.peek();
}

export function readHabits(mode: HabitsMode, sessionId?: string): Promise<HabitsSnapshot> {
  return repository.read(mode, sessionId);
}

function announce() {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(HABITS_CHANGED));
}

export function packHabits(): Promise<PortableHabits | null> {
  return repository.pack();
}

export async function unpackHabits(value: unknown): Promise<() => Promise<void>> {
  const undo = await repository.unpack(readMode(), value);
  announce();
  return async () => { await undo(); announce(); };
}

export async function dispatchHabits(mode: HabitsMode, command: HabitsCommand, sessionId?: string): Promise<HabitsDispatchResult> {
  const scope = currentHabitsScope();
  if (sessionId) await repository.read(mode, sessionId);
  if (currentHabitsScope() !== scope) throw new Error(SCOPE_ERROR);
  const result = await repository.dispatch(mode, command);
  announce();
  return result;
}

const UPDATE_EVENTS = [COMPANION_CHANGED, PROVIDER_CREDENTIALS_CHANGED_EVENT, "focus"];
const OBSERVED_STORAGE = new Set([companionPreference, DECLARED_PROFILE_STORAGE_KEY]);

export function subscribeHabits(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const events = [HABITS_CHANGED, DECLARED_PROFILE_CHANGED_EVENT, ...UPDATE_EVENTS];
  const storageChanged = (event: StorageEvent) => { if (!event.key || OBSERVED_STORAGE.has(event.key)) listener(); };
  for (const event of events) window.addEventListener(event, listener);
  window.addEventListener("storage", storageChanged);
  const clock = window.setInterval(listener, 30_000);
  return () => {
    window.clearInterval(clock);
    for (const event of events) window.removeEventListener(event, listener);
    window.removeEventListener("storage", storageChanged);
  };
}

/** Follow the current chat even when its Care and Habits views are closed. */
export function startHabitsEvidence(sessionId?: string): () => void {
  if (typeof window === "undefined") return () => {};
  let stopped = false;
  let pending = false;
  let collect = false;
  let running = false;
  const refresh = (event?: Event) => {
    if (stopped) return;
    pending = true;
    collect ||= event === undefined || HABIT_EVIDENCE_EVENTS.includes(event.type);
    if (running) return;
    running = true;
    void (async () => {
      while (pending && !stopped) {
        pending = false;
        const observeSession = collect ? sessionId : undefined;
        collect = false;
        try {
          await repository.read(readMode(), observeSession);
          if (!stopped) announce();
        } catch {
          // Storage may still be initializing, or the learner may have just
          // switched accounts. The next focus, mode or evidence change retries.
        }
      }
      running = false;
    })();
  };
  const events = [...UPDATE_EVENTS, ...HABIT_EVIDENCE_EVENTS];
  const storageChanged = (event: StorageEvent) => { if (!event.key || event.key === companionPreference) refresh(event); };
  for (const event of events) window.addEventListener(event, refresh);
  window.addEventListener("storage", storageChanged);
  refresh();
  return () => {
    stopped = true;
    for (const event of events) window.removeEventListener(event, refresh);
    window.removeEventListener("storage", storageChanged);
  };
}
