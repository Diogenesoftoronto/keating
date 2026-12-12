import { parseVerificationReturn } from "@keating/learner-contracts";
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { KeatingGlyph } from "../design-system/glyphs";
import { Footer } from "../components/Footer";
import { Nav } from "../components/Nav";
import { EmailConfirmSheet } from "../components/NotOrganicEmailConfirm";
import { clearPendingEmailVerification, createEmailVerificationApi, pendingEmailVerification } from "../notorganic-provider/email-verification";
import { NotOrganicInviteForm } from "../components/NotOrganicInviteForm";
import { NotOrganicPublicClient, publicClientConfig, safeAuthorizationReturnTo, type NotOrganicProviderSession } from "../notorganic-provider/public-client";
import { beginNotOrganicAuthorization, notOrganicPublicClient } from "../notorganic-provider";
import { confirmationInviteFailure, isTerminalInviteRefusal, inviteEntry, inviteEntryHref, NotOrganicAuthorizationError, type NotOrganicAuthorizationContinuation } from "../notorganic-provider/authorization-contract";
import { authorizePendingChatTurn } from "../notorganic-provider/pending-chat-turn";
import { finishSignInReturn, signInReturnSearch } from "../lib/sign-in-return";
import "./notorganic-callback.css";

/**
 * The callback's last step once sign-in completes. The one-time values and the destination
 * (which can carry an invite token) are spent before the tab leaves for the destination.
 */
export function leaveCompletedCallback(
	client: Pick<NotOrganicPublicClient, "forgetCompletedDestination">,
	session: Pick<NotOrganicProviderSession, "returnTo">,
	go: (destination: string) => void = destination => window.location.replace(destination),
): void {
	// Return where sign-in began. A pending turn resumes only when its
	// own chat is open, never by pulling the learner into it.
	authorizePendingChatTurn();
	finishSignInReturn();
	client.forgetCompletedDestination();
	go(safeAuthorizationReturnTo(session.returnTo));
}

/** Completes the provider-owned redirect; it never accepts an account id from the URL. The entry has already taken the query off the address. */
export function NotOrganicCallback() {
	const navigate = useNavigate();
	const [portalReturn] = useState(() => {
		const search = signInReturnSearch();
		if (!pendingEmailVerification() || ["code", "state", "invite", "error"].some(key => search.has(key))) return null;
		return parseVerificationReturn(search);
	});
	const [sheetOpen, setSheetOpen] = useState(true);
	const [entry] = useState(() => {
		if (portalReturn) return null;
		if (typeof window === "undefined") return null;
		const config = publicClientConfig();
		const pending = config ? new NotOrganicPublicClient(config).pendingInvite() : undefined;
		return inviteEntry(signInReturnSearch(), pending);
	});
	const [terminalInviteIssue] = useState(() => {
		if (typeof window === "undefined" || portalReturn) return null;
		return confirmationInviteFailure(signInReturnSearch());
	});
	const [error, setError] = useState<Error | null>(terminalInviteIssue);
	const [startError, setStartError] = useState<string | null>(null);
	const [retrying, setRetrying] = useState(false);
	const started = useRef(false);
	const resume = async () => {
		const client = notOrganicPublicClient();
		if (!client) throw new Error("This Keating deployment has not enabled Not Organic sign-in.");
		const pending = pendingEmailVerification();
		const continuation = client.retryAuthorizationContinuation(signInReturnSearch());
		const held = client.pendingInvite();
		const returnTo = safeAuthorizationReturnTo(pending?.returnTo ?? continuation?.returnTo ?? "/chat");
		if (client.getSession() && await client.activeSession({ refresh: true })) {
			clearPendingEmailVerification();
			leaveCompletedCallback(client, { returnTo });
			return;
		}
		await beginNotOrganicAuthorization(returnTo, continuation?.requiredScopes ?? pending?.requiredScopes, undefined, {
			invite: continuation?.invite ?? held?.invite, afterConfirmation: true, selectAccount: false,
		});
	};

	useEffect(() => {
		if (started.current || entry || terminalInviteIssue) return;
		started.current = true;
		if (portalReturn) {
			if (portalReturn.kind === "confirmed") void resume().catch(cause => setError(cause instanceof Error ? cause : new Error("Sign-in could not be completed.")));
			return;
		}
		const config = publicClientConfig();
		if (!config) {
			setError(new Error("This Keating deployment has not enabled Not Organic sign-in."));
			return;
		}
		const client = new NotOrganicPublicClient(config);
		void client.completeAuthorization(signInReturnSearch())
			.then(session => leaveCompletedCallback(client, session))
			.catch((cause: unknown) => setError(cause instanceof Error ? cause : new Error("Not Organic sign-in could not be completed.")));
	}, [entry, terminalInviteIssue]);

	const start = async (continuation: NotOrganicAuthorizationContinuation) => {
		setRetrying(true);
		setStartError(null);
		try {
			const { returnTo, requiredScopes, invite, afterConfirmation, signup } = continuation;
			await beginNotOrganicAuthorization(returnTo, requiredScopes, undefined, { invite, afterConfirmation, signup });
		} catch (cause) {
			if (cause instanceof NotOrganicAuthorizationError && isTerminalInviteRefusal(cause.code)) setError(cause);
			else setStartError(cause instanceof Error ? cause.message : "Sign-in could not open. Please try again.");
			setRetrying(false);
		}
	};
	const issue = error instanceof NotOrganicAuthorizationError ? error : null;
	const confirmEmail = issue?.code === "email_not_verified" || (portalReturn?.kind === "error" && !error);
	const pending = confirmEmail ? pendingEmailVerification() : null;
	const api = useMemo(() => confirmEmail ? createEmailVerificationApi({ pending: pendingEmailVerification(), client: notOrganicPublicClient() }) : null, [confirmEmail]);
	const retiredInvite = issue && isTerminalInviteRefusal(issue.code) ? issue : null;
	const retry = () => start(notOrganicPublicClient()?.retryAuthorizationContinuation(signInReturnSearch()) ?? { returnTo: "/chat" });
	const recovery = issue?.recovery;
	const inviteRecovery = terminalInviteIssue ?? retiredInvite;
	const inviteDestination = inviteRecovery?.continuation.returnTo ?? "/chat";

	return (
		<div className="retro-layout retro-page">
			<Nav />
			<main className="notorganic-callback">
				<section aria-labelledby="connection-title" aria-busy={retrying || (!entry && !error)}>
					{entry && !inviteRecovery ? <>
						<KeatingGlyph name="key" size={28} className="connection-icon" />
						<NotOrganicInviteForm invite={entry.invite} confirmed={entry.afterConfirmation} busy={retrying}
							onContinue={invite => void start({
								invite, afterConfirmation: entry.afterConfirmation, signup: !entry.afterConfirmation,
								returnTo: safeAuthorizationReturnTo(entry.returnTo || "/chat"),
							})} />
					</> : <>
						{error ? <KeatingGlyph name="alert" size={28} className="connection-icon" /> : <KeatingGlyph name="spin" size={28} className="connection-icon k-glyph-working" />}
						<h1 id="connection-title" className="notorganic-callback-title">{confirmEmail ? "Confirm your email" : terminalInviteIssue || retiredInvite ? "Check your invite"
							: error ? "Let’s reconnect" : "Connecting your account"}</h1>
						<p className="connection-message" role={error ? "alert" : "status"}>{confirmEmail
							? "Follow the confirmation link from Not Organic, then return to Keating."
							: error?.message ?? "Confirming your Not Organic sign-in. You’ll return to Keating in a moment."}</p>
						{confirmEmail && api && !sheetOpen && <button type="button" className="connection-primary" onClick={() => setSheetOpen(true)}>Confirm email</button>}
						{confirmEmail && recovery?.emailHint && <p className="connection-message">Check {recovery.emailHint}.</p>}
						{issue?.supportId && <p className="connection-message">Support reference {issue.supportId}</p>}
						{error && <div className="connection-actions">
							{recovery?.resendUrl && <a href={recovery.resendUrl} rel="noreferrer">Resend confirmation</a>}
							{recovery?.updateEmailUrl && <a href={recovery.updateEmailUrl} rel="noreferrer">Correct email address</a>}
							{recovery?.portalUrl && <a href={recovery.portalUrl} rel="noreferrer">Open email recovery</a>}
							{inviteRecovery ? <>
								<a className="connection-primary" href={inviteEntryHref(inviteDestination, { fresh: true })}>Enter another invite</a>
								<button type="button" disabled={retrying} onClick={() => void start({ returnTo: inviteDestination })}>Sign in without this invite</button>
							</> : <button type="button" className="connection-primary" disabled={retrying} onClick={() => void retry()}>
								{retrying ? "Opening sign-in…" : confirmEmail && !recovery?.resendUrl && !recovery?.portalUrl ? "Open Not Organic email recovery" : "Try sign-in again"}
							</button>}
							<button type="button" onClick={() => navigate({ to: "/chat" })}>Back to chat</button>
						</div>}
					</>}
					{startError && <p className="connection-message" role="alert">{startError}</p>}
				</section>
			</main>
			{confirmEmail && sheetOpen && api && <EmailConfirmSheet api={api} emailHint={pending?.verification?.emailHint}
				resendAvailableAt={pending?.verification?.resendAvailableAt} portalReturn={portalReturn}
				onConfirmed={resume} onContinueWithoutCode={resume} onDismiss={() => setSheetOpen(false)} />}
			<Footer />
		</div>
	);
}
