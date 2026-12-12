import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import type * as WebBrowserModule from "expo-web-browser";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import {
  VERIFICATION_CODE_LENGTH,
  confirmEmailReducer,
  initialConfirmEmailState,
  parseVerificationReturn,
  secondsUntil,
  type VerificationReturn,
} from "@keating/learner-contracts";
import { Screen } from "@/components/Screen";
import { ConfirmEmailView } from "@/components/ConfirmEmailView";
import { mobileVerificationTransport } from "@/lib/notorganic-account/client";
import { defaultNotOrganicAccountConfig } from "@/lib/notorganic-account/contracts";
import { createMobileVerificationApi } from "@/lib/notorganic-account/verification";
import { useNotOrganicAccount } from "@/state/NotOrganicAccountProvider";

const AUTO_CONTINUE_MS = 1_200;

function webBrowser(): typeof WebBrowserModule {
  return require("expo-web-browser") as typeof WebBrowserModule;
}

function portalReturnFrom(params: Record<string, string | string[] | undefined>): VerificationReturn | null {
  const search = new URLSearchParams();
  for (const key of ["confirmed", "confirmation_error", "support_id"]) {
    const raw = params[key];
    const value = Array.isArray(raw) ? raw[0] : raw;
    if (value !== undefined) search.set(key, value);
  }
  return parseVerificationReturn(search);
}

/** Confirm-email modal. Opened from the account screen, and from the portal's deep link back into the app. */
export default function ConfirmEmailScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<Record<string, string | string[]>>();
  const { verification, session, resumeAfterEmailConfirmation } = useNotOrganicAccount();
  const config = useMemo(() => defaultNotOrganicAccountConfig(), []);
  const api = useMemo(() => createMobileVerificationApi({ pending: verification, session, transport: mobileVerificationTransport(config), config }),
    // One API per handoff; a refreshed session does not reset the screen.
    [verification?.createdAt, config]);
  const initialReturn = useMemo(() => portalReturnFrom(params), [params]);
  const [state, dispatch] = useReducer(confirmEmailReducer, undefined, () => {
    const base = initialConfirmEmailState({ verification: verification?.verification ?? null, canUseCode: api.canUseCode, ...(api.portalUrl ? { portalUrl: api.portalUrl } : {}) });
    return initialReturn ? confirmEmailReducer(base, { type: "portal-return", result: initialReturn }) : base;
  });
  const stateRef = useRef(state);
  stateRef.current = state;
  const [now, setNow] = useState(() => Date.now());
  const [checking, setChecking] = useState(false);
  const [continuing, setContinuing] = useState(false);
  const [resumeError, setResumeError] = useState<string | null>(null);
  const resumed = useRef(false);

  useEffect(() => {
    if (secondsUntil(state.resendAvailableAt, Date.now()) <= 0) return;
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [state.resendAvailableAt]);

  useEffect(() => {
    if (!api.canUseCode) return;
    api.status().then(status => dispatch({ type: "status", status })).catch(() => undefined);
  }, [api]);

  const resume = useCallback(async () => {
    if (resumed.current) return;
    resumed.current = true;
    setContinuing(true);
    setResumeError(null);
    try {
      await resumeAfterEmailConfirmation();
      router.replace("/account" as never);
    } catch (cause) {
      resumed.current = false;
      setResumeError(cause instanceof Error ? cause.message : "Keating couldn’t continue. Try again.");
    } finally {
      setContinuing(false);
    }
  }, [resumeAfterEmailConfirmation, router]);

  useEffect(() => {
    if (state.phase !== "confirmed") return;
    const timer = setTimeout(() => void resume(), AUTO_CONTINUE_MS);
    return () => clearTimeout(timer);
  }, [state.phase, resume]);

  const fail = (cause: unknown, fallback: string) => dispatch({ type: "unknown", message: cause instanceof Error ? cause.message : fallback });

  return (
    <Screen title={state.phase === "confirmed" ? "You’re confirmed" : "Confirm your email"}
      subtitle={state.phase === "confirmed" ? undefined : "Not Organic needs to confirm your email before Keating can use your account."}>
      <Stack.Screen options={{ presentation: "modal" }} />
      <ConfirmEmailView
        state={state}
        now={now}
        checking={checking}
        continuing={continuing}
        resumeError={resumeError}
        onCode={value => dispatch({ type: "code", value })}
        onSubmit={code => {
          const value = code ?? stateRef.current.code;
          if (stateRef.current.phase !== "entering" || value.length !== VERIFICATION_CODE_LENGTH) return;
          if (code) dispatch({ type: "code", value: code });
          dispatch({ type: "submit" });
          api.confirm(value).then(outcome => dispatch({ type: "confirm-result", outcome })).catch(cause => fail(cause, "We couldn’t check that code."));
        }}
        onResend={() => {
          if (stateRef.current.resending) return;
          dispatch({ type: "resend" });
          api.resend().then(outcome => { dispatch({ type: "resend-result", outcome }); setNow(Date.now()); })
            .catch(cause => dispatch({ type: "resend-result", outcome: { kind: "failed", message: cause instanceof Error ? cause.message : "We couldn’t send a new code." } }));
        }}
        onChangeStart={() => dispatch({ type: "change-start" })}
        onChangeCancel={() => dispatch({ type: "change-cancel" })}
        onChangeSubmit={email => {
          dispatch({ type: "change-submit" });
          api.changeEmail(email).then(result => dispatch(result.ok
            ? { type: "change-result", ok: true, email, ...(result.resendAvailableAt ? { resendAvailableAt: result.resendAvailableAt } : {}) }
            : { type: "change-result", ok: false, message: result.message })).catch(cause => fail(cause, "We couldn’t change the address."));
        }}
        onOpenPortal={() => {
          if (!api.portalUrl) return;
          // The portal returns to keating:///notorganic/callback?confirmed=1; the auth session hands that URL back here.
          void webBrowser().openAuthSessionAsync(api.portalUrl, config.redirectUri).then(result => {
            if (result.type !== "success") return;
            const portalReturn = parseVerificationReturn(new URL(result.url).searchParams);
            if (portalReturn) dispatch({ type: "portal-return", result: portalReturn });
          }).catch(cause => fail(cause, "The confirmation page couldn’t open."));
        }}
        onCheckAgain={() => {
          if (!api.canUseCode) { void resume(); return; }
          setChecking(true);
          api.status().then(status => {
            dispatch({ type: "status", status });
            if (!status.confirmed) dispatch({ type: "unknown", message: "We haven’t seen a confirmation yet. Enter the code, or use the link in the email." });
          }).catch(cause => fail(cause, "We couldn’t check your confirmation.")).finally(() => setChecking(false));
        }}
        onContinue={() => void resume()}
        onDismiss={() => router.back()}
      />
    </Screen>
  );
}
