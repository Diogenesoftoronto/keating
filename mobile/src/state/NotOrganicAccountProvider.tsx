import { createContext, type PropsWithChildren, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { defaultNotOrganicAccountConfig, mobileJudgementAccountConfig, mobileTabularAccountConfig } from "@/lib/notorganic-account/contracts";
import type { NotOrganicAccountSnapshot, NotOrganicDeviceSession } from "@/lib/notorganic-account/contracts";
import { beginNotOrganicLogin, completeAuthorizationFromUrl } from "@/lib/notorganic-account/auth";
import { loadAccountSnapshot, refreshDeviceSession, revokeDeviceSession } from "@/lib/notorganic-account/client";
import {
  NotOrganicEmailNotVerifiedError,
  clearMobileVerification,
  pendingMobileVerification,
  subscribeMobileVerification,
  type PendingMobileVerification,
} from "@/lib/notorganic-account/verification";
import { clearDeviceSession, clearPendingAuthorization, loadDeviceSession } from "@/lib/notorganic-account/credentials";
import { deleteDeviceKey } from "@/lib/notorganic-account/dpop";
import { mobileKnowledgeAccountConfig } from "@/lib/notorganic-account/knowledge";
import {
  fetchPedagogyArtifactBytes,
  loadActiveMobilePedagogyRevision,
} from "@/lib/notorganic-account/evolution";

const ACCOUNT_PEDAGOGY_PROJECT_ID = "keating-account";
const MOBILE_PEDAGOGY_SUPPORT = Object.freeze({
  agentApi: "keating-agent-hooks-v1",
  learnerContract: 1,
  mobileSdk: "56",
  capabilities: ["prompt-set", "teacher-policy"] as const,
});

export interface ActiveAccountPedagogy {
  revisionId: string;
  systemPrompt: string | null;
  teacherPolicy: string | null;
}

/** `unconfirmed`: Not Organic refused sign-in until the learner confirms their email (no session yet). */
type AccountStatus = "loading" | "signed-out" | "authorizing" | "signed-in" | "unconfirmed" | "error";
type LoginOptions = { judgement?: boolean; tabular?: boolean; knowledge?: boolean; knowledgeTools?: boolean; selectAccount?: boolean };

interface NotOrganicAccountContextValue {
  status: AccountStatus;
  session: NotOrganicDeviceSession | null;
  account: NotOrganicAccountSnapshot | null;
  activePedagogy: ActiveAccountPedagogy | null;
  evolutionError: string | null;
  error: string | null;
  /** Set while Not Organic is waiting for the learner to confirm their email. */
  verification: PendingMobileVerification | null;
  /** After confirmation: renew the kept session, or finish sign-in without the account chooser. */
  resumeAfterEmailConfirmation(): Promise<void>;
  login(options?: LoginOptions): Promise<void>;
  completeLogin(callbackUrl: string): Promise<void>;
  logout(): Promise<void>;
  refresh(): Promise<void>;
}

const Context = createContext<NotOrganicAccountContextValue | null>(null);

export function NotOrganicAccountProvider({ children }: PropsWithChildren) {
  const [status, setStatus] = useState<AccountStatus>("loading");
  const [session, setSession] = useState<NotOrganicDeviceSession | null>(null);
  const [account, setAccount] = useState<NotOrganicAccountSnapshot | null>(null);
  const [activePedagogy, setActivePedagogy] = useState<ActiveAccountPedagogy | null>(null);
  const [evolutionError, setEvolutionError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [verification, setVerification] = useState<PendingMobileVerification | null>(() => pendingMobileVerification());
  useEffect(() => subscribeMobileVerification(setVerification), []);

  const hydratePedagogy = useCallback(async () => {
    try {
      const active = await loadActiveMobilePedagogyRevision({
        projectId: ACCOUNT_PEDAGOGY_PROJECT_ID,
        support: MOBILE_PEDAGOGY_SUPPORT,
      });
      if (!active) {
        setActivePedagogy(null);
        setEvolutionError(null);
        return;
      }
      let systemPrompt: string | null = null;
      let teacherPolicy: string | null = null;
      for (const artifact of active.revision.artifacts) {
        if (artifact.kind !== "prompt-set" && artifact.kind !== "teacher-policy") continue;
        const bytes = await fetchPedagogyArtifactBytes(artifact);
        const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        if (artifact.kind === "prompt-set") {
          if (artifact.mediaType === "text/markdown" || artifact.mediaType === "text/plain") {
            systemPrompt = text.trim() && text.length <= 1_000_000 ? text : null;
          } else if (artifact.mediaType === "application/json") {
            const value = JSON.parse(text) as { schemaVersion?: unknown; prompts?: { system?: unknown } };
            const candidate = value?.schemaVersion === 1 ? value.prompts?.system : null;
            systemPrompt = typeof candidate === "string" && candidate.trim() && candidate.length <= 1_000_000
              ? candidate
              : null;
          }
        } else if (artifact.mediaType === "application/json" && text.length <= 64_000) {
          const value = JSON.parse(text) as unknown;
          if (value && typeof value === "object" && !Array.isArray(value)) teacherPolicy = JSON.stringify(value);
        }
      }
      setActivePedagogy({ revisionId: active.revision.id, systemPrompt, teacherPolicy });
      setEvolutionError(null);
    } catch (cause) {
      setActivePedagogy(null);
      setEvolutionError(cause instanceof Error ? cause.message : "Could not load account pedagogy evolution.");
    }
  }, []);

  const hydrateAccount = useCallback(async (nextSession: NotOrganicDeviceSession) => {
    setSession(nextSession);
    setAccount(null);
    setStatus("signed-in");
    try {
      setAccount(await loadAccountSnapshot());
      const confirmed = await loadDeviceSession();
      if (confirmed?.accessToken === nextSession.accessToken) setSession(confirmed);
      setError(null);
    } catch (cause) {
      // Keep the durable login through transient network failures. A rejected
      // refresh will surface on the next explicit account action.
      setError(cause instanceof Error ? cause.message : "Could not load the Not Organic account.");
    }
    await hydratePedagogy();
  }, [hydratePedagogy]);

  useEffect(() => {
    void loadDeviceSession().then((stored) => {
      if (!stored) { setStatus("signed-out"); return; }
      return hydrateAccount(stored);
    }).catch((cause) => {
      setError(cause instanceof Error ? cause.message : "Could not restore the Not Organic login.");
      setStatus("error");
    });
  }, [hydrateAccount]);

  const login = useCallback(async (options?: LoginOptions) => {
    setStatus("authorizing");
    setError(null);
    try {
      let config = defaultNotOrganicAccountConfig();
      const granted = session?.scope.split(/\s+/) ?? [];
      if (options?.judgement || granted.includes("judgement:evaluate")) config = mobileJudgementAccountConfig(config);
      if (options?.tabular || granted.includes("tabular:predict")) config = mobileTabularAccountConfig(config);
      if (options?.knowledge || options?.knowledgeTools || granted.includes("knowledge:read")) config = mobileKnowledgeAccountConfig(config, options?.knowledgeTools || granted.includes("knowledge:tools"), session?.scope);
      const next = await beginNotOrganicLogin(config, { selectAccount: options?.selectAccount });
      if (!next) { setStatus(session ? "signed-in" : pendingMobileVerification() ? "unconfirmed" : "signed-out"); return; }
      clearMobileVerification();
      await hydrateAccount(next);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Not Organic sign-in failed.");
      setStatus(session ? "signed-in" : cause instanceof NotOrganicEmailNotVerifiedError ? "unconfirmed" : "error");
    }
  }, [hydrateAccount, session]);

  const completeLogin = useCallback(async (callbackUrl: string) => {
    setStatus("authorizing");
    setError(null);
    try {
      const next = await completeAuthorizationFromUrl(callbackUrl);
      clearMobileVerification();
      await hydrateAccount(next);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Not Organic sign-in failed.");
      setStatus(session ? "signed-in" : cause instanceof NotOrganicEmailNotVerifiedError ? "unconfirmed" : "error");
      throw cause;
    }
  }, [hydrateAccount, session]);

  const resumeAfterEmailConfirmation = useCallback(async () => {
    const stored = await loadDeviceSession();
    if (!stored) {
      clearMobileVerification();
      await login({ selectAccount: false });
      return;
    }
    // Renew now so later requests carry a credential issued after confirmation.
    const renewed = await refreshDeviceSession();
    clearMobileVerification();
    setError(null);
    await hydrateAccount(renewed);
  }, [hydrateAccount, login]);

  const logout = useCallback(async () => {
    // Hide account-bound predictions and cancel opted-in work immediately, including during a slow revoke.
    setSession(null);
    setAccount(null);
    setActivePedagogy(null);
    setEvolutionError(null);
    setError(null);
    setStatus("signed-out");
    clearMobileVerification();
    await revokeDeviceSession().catch(() => undefined);
    await Promise.all([clearDeviceSession(), clearPendingAuthorization(), deleteDeviceKey().catch(() => undefined)]);
  }, []);

  const refresh = useCallback(async () => {
    const stored = await loadDeviceSession();
    if (!stored) { setStatus("signed-out"); return; }
    await hydrateAccount(stored);
  }, [hydrateAccount]);

  const value = useMemo(
    () => ({ status, session, account, activePedagogy, evolutionError, error, verification, resumeAfterEmailConfirmation, login, completeLogin, logout, refresh }),
    [status, session, account, activePedagogy, evolutionError, error, verification, resumeAfterEmailConfirmation, login, completeLogin, logout, refresh],
  );
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useNotOrganicAccount(): NotOrganicAccountContextValue {
  const value = useContext(Context);
  if (!value) throw new Error("useNotOrganicAccount must be used within NotOrganicAccountProvider.");
  return value;
}
