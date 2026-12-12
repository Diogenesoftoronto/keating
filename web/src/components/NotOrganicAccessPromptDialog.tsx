import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { KeatingGlyph } from "../design-system/glyphs";
import { KeatingBot } from "./KeatingBot";
import { css, cx } from "../../styled-system/css";
import { iconButton, primaryButton } from "../../styled-system/recipes";
import {
	beginNotOrganicAuthorization,
	getNotOrganicAccount,
	getNotOrganicWallet,
	isNotOrganicFeatureEnabled,
	notOrganicPublicClient,
	type NotOrganicAccount,
	type NotOrganicWallet,
} from "../notorganic-provider";
import { formatCreditBalance, normalizeCreditWallet } from "../notorganic-provider/credit-wallet";
import { NotOrganicCreditRecovery } from "./NotOrganicCreditRecovery";
import { EmailConfirmSheet } from "./NotOrganicEmailConfirm";
import {
	EMAIL_UNCONFIRMED_EVENT,
	clearPendingEmailVerification,
	createEmailVerificationApi,
	pendingEmailVerification,
} from "../notorganic-provider/email-verification";
import {
	DEFAULT_NOTORGANIC_PACK_ID,
	getNotOrganicPack,
	type NotOrganicPack,
	type NotOrganicPackId,
} from "../notorganic-provider/packs";

type NotOrganicPromptRequest = {
	id: string;
	packId?: NotOrganicPackId;
	allowSignIn?: boolean;
	reconnect?: boolean;
	/** A signed-in account needs additional permissions, not another signup. */
	consent?: boolean;
	requiredScopes?: readonly string[];
	checkoutReturned?: boolean;
	/** Not Organic refused an unconfirmed email; show the confirm-email sheet. */
	emailConfirmation?: boolean;
	resolve: (success: boolean) => void;
};

let activePrompt: NotOrganicPromptRequest | null = null;

export function getActiveNotOrganicPrompt(): NotOrganicPromptRequest | null {
	return activePrompt;
}

function emitPromptChange() {
	window.dispatchEvent(new CustomEvent("keating:notorganic-prompt-changed"));
}

export async function hasNotOrganicProductSession(): Promise<boolean> {
	try {
		const client = notOrganicPublicClient();
		if (client) return client.getSession() !== null;
		if (!isNotOrganicFeatureEnabled()) return false;
		await getNotOrganicAccount();
		return true;
	} catch {
		return false;
	}
}

export async function promptNotOrganicAccess(
	options: { packId?: NotOrganicPackId; force?: boolean; allowSignIn?: boolean; reconnect?: boolean; consent?: boolean; requiredScopes?: readonly string[]; checkoutReturned?: boolean } = {},
): Promise<boolean> {
	if (typeof window === "undefined") return false;
	if (!isNotOrganicFeatureEnabled() && !(options.allowSignIn && !options.packId)) return false;
	if (!options.force && !options.reconnect && !options.consent && !options.packId && await hasNotOrganicProductSession()) return true;

	activePrompt?.resolve(false);
	return new Promise((resolve) => {
		activePrompt = {
			id: crypto.randomUUID(),
			// A refusal recorded earlier in this tab (sign-in or refresh) still blocks the account.
			emailConfirmation: !options.packId && !options.consent && pendingEmailVerification() !== null,
			packId: options.packId,
			allowSignIn: options.allowSignIn,
			reconnect: options.reconnect,
			consent: options.consent,
			requiredScopes: options.requiredScopes,
			checkoutReturned: options.checkoutReturned,
			resolve,
		};
		emitPromptChange();
	});
}

/**
 * Ask the learner to confirm their email. Resolves true once confirmed and the
 * session renewed, so the blocked action can carry on; false if dismissed.
 * An open access prompt switches to confirm mode and keeps its caller waiting.
 */
export function promptNotOrganicEmailConfirmation(): Promise<boolean> {
	if (typeof window === "undefined") return Promise.resolve(false);
	const current = activePrompt;
	if (current) {
		if (!current.emailConfirmation) {
			activePrompt = { ...current, emailConfirmation: true };
			emitPromptChange();
		}
		return new Promise(resolve => {
			const original = activePrompt!.resolve;
			activePrompt!.resolve = success => { original(success); resolve(success); };
		});
	}
	return new Promise(resolve => {
		activePrompt = { id: crypto.randomUUID(), emailConfirmation: true, resolve };
		emitPromptChange();
	});
}

export function closeNotOrganicPrompt(success: boolean) {
	if (!activePrompt) return;
	const request = activePrompt;
	activePrompt = null;
	request.resolve(success);
	emitPromptChange();
}

/** A failed account credential requires fresh authorization, even if a session remains stored. */
export async function connectNotOrganicPrompt(request: NotOrganicPromptRequest): Promise<string | undefined> {
	if (activePrompt?.id !== request.id) return;
	const client = notOrganicPublicClient();
	if (request.consent || request.reconnect || (client && !client.getSession()) || (!client && request.allowSignIn)) {
		await beginNotOrganicAuthorization(`${window.location.pathname}${window.location.search}`, request.requiredScopes,
			() => activePrompt?.id === request.id);
		return;
	}
	if (client && !request.packId && !request.checkoutReturned) {
		if (activePrompt?.id === request.id) closeNotOrganicPrompt(true);
		return;
	}
	const [account, wallet] = await Promise.all([getNotOrganicAccount(), getNotOrganicWallet()]);
	if (activePrompt?.id === request.id) {
		if (!request.packId && !request.checkoutReturned) closeNotOrganicPrompt(true);
		return accountSummary(account, wallet);
	}
}

function accountSummary(account: NotOrganicAccount, wallet: NotOrganicWallet): string {
	const identity = account.did ?? account.id;
	const balance = `${formatCreditBalance(normalizeCreditWallet(wallet).availableMicros)} available`;
	return `${identity} · ${balance}`;
}

export interface NotOrganicAccessPanelProps {
	loading?: boolean;
	error?: string;
	summary?: string;
	connected?: boolean;
	reconnect?: boolean;
	/** A signed-in account needs additional permissions, not another signup. */
	consent?: boolean;
	pack?: NotOrganicPack;
	onConnect(): void;
	onDismiss(): void;
	onCheckout?(): void;
	creditContent?: ReactNode;
	onUseInvite?(): void;
}

/** Native modal semantics keep keyboard focus here and make the page behind it inert. */
export function NotOrganicAccessPanel({ loading = false, error, summary, connected = false, reconnect = false, consent = false, pack, onConnect, onDismiss, onCheckout, creditContent, onUseInvite }: NotOrganicAccessPanelProps) {
	const dialog = useRef<HTMLDialogElement>(null);
	const titleId = useId();
	const descriptionId = useId();
	// Capture before React mounts the autofocus button, not after it steals focus.
	const [priorFocus] = useState(() => typeof document !== "undefined" && document.activeElement instanceof HTMLElement ? document.activeElement : null);
	useEffect(() => {
		const element = dialog.current;
		element?.showModal();
		return () => {
			element?.close();
			if (priorFocus?.isConnected) priorFocus.focus();
		};
	}, [priorFocus]);

	return <dialog ref={dialog} aria-labelledby={titleId} aria-describedby={descriptionId}
		onCancel={event => { event.preventDefault(); onDismiss(); }}
		onKeyDown={event => { if (event.key === "Escape") { event.preventDefault(); onDismiss(); } }}
		className={css({ width: "calc(100% - 2rem)", maxWidth: "28rem", maxHeight: "calc(100dvh - 2rem)", margin: "auto", padding: 0, borderRadius: "0.5rem", border: "1px solid var(--border)", backgroundColor: "var(--background)", color: "var(--foreground)", boxShadow: "var(--shadow-xl)", overflowY: "auto", "&::backdrop": { backgroundColor: "color-mix(in srgb, var(--background) 70%, transparent)", backdropFilter: "blur(4px)" } })}>
		<header className={css({ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "0.75rem", padding: "1rem", borderBottom: "1px solid var(--border)" })}>
			<div className={css({ display: "flex", alignItems: "center", gap: "0.625rem" })}>
				<KeatingGlyph name="key" size={20} className={css({ color: "var(--primary)" })} />
				<h2 id={titleId} className={css({ fontSize: "1.125rem", fontWeight: 600 })}>{creditContent ? "Your Keating credits" : pack ? "Add Keating credits" : consent ? "Approve model access" : reconnect ? "Sign in to Not Organic" : "Use Keating’s model"}</h2>
			</div>
			<button type="button" onClick={onDismiss} aria-label={consent ? "Close model access" : "Close account sign-in"} className={cx(iconButton({ size: "md", tone: "ghost" }), css({ minWidth: "2.75rem", minHeight: "2.75rem" }))}><KeatingGlyph name="x" size={18} /></button>
		</header>
		{creditContent ? <div id={descriptionId} className={css({ padding: "0.75rem" })}>{creditContent}</div> : <div className={css({ display: "flex", flexDirection: "column", gap: "1rem", padding: "1.25rem" })}>
			{/* The sign-in ask is the first thing many people ever see of Keating.
			    The bot switches to `connecting` while the handshake runs, so the
			    wait has something in it other than a disabled button. */}
			<div className={css({ display: "flex", alignItems: "flex-start", gap: "0.875rem" })}>
			<KeatingBot size={64} state={loading ? "connecting" : connected ? "settled" : "greeting"} label="" />
			<p id={descriptionId} className={css({ fontSize: "0.9375rem", lineHeight: 1.6 })}>{pack
				? <>Add <strong>${pack.priceUsd}</strong> in Keating credits with your Not Organic account.</>
				: consent ? <>You’re signed in to <strong>Not Organic</strong>. Review access to your selected model to continue.</>
				: reconnect ? <>Sign in with <strong>Not Organic</strong> to approve access to your selected model.</>
				: <>Sign up or sign in with <strong>Not Organic</strong> to use Keating’s hosted models. Sign-in also turns on web search and learning extraction from your lessons; you can turn either off in Settings.</>}</p>
			</div>
			{summary && <p role="status" className={css({ fontSize: "0.875rem", overflowWrap: "anywhere" })}>{summary}</p>}
			{error && <p role="alert" className={css({ fontSize: "0.875rem", color: "var(--destructive)", overflowWrap: "anywhere" })}>{error}</p>}
			{onUseInvite && <button type="button" disabled={loading} onClick={onUseInvite} className={css({ color: "var(--primary)", textDecoration: "underline", alignSelf: "flex-start" })}>Use a Keating invite</button>}
			<div className={css({ display: "flex", flexWrap: "wrap", justifyContent: "flex-end", gap: "0.75rem" })}>
				<button type="button" onClick={onDismiss} className={css({ minHeight: "2.75rem", paddingInline: "1rem", borderRadius: "0.375rem", border: "1px solid var(--border)", fontSize: "0.875rem", cursor: "pointer", _hover: { backgroundColor: "var(--secondary)" } })}>Not now</button>
				<button type="button" autoFocus className={cx(primaryButton(), css({ minHeight: "2.75rem", paddingInline: "1rem" }))} onClick={onConnect} disabled={loading}>
					{loading ? "Connecting…" : consent ? "Review access" : connected ? (pack ? "Refresh wallet" : "Continue") : reconnect ? "Sign in / Sign up" : "Sign up / Sign in"}
				</button>
				{pack && onCheckout && <button type="button" className={cx(primaryButton(), css({ minHeight: "2.75rem", paddingInline: "1rem" }))} onClick={onCheckout} disabled={loading}>Continue to checkout</button>}
			</div>
		</div>}
	</dialog>;
}

export function NotOrganicAccessPromptDialog() {
	const [request, setRequest] = useState(activePrompt);
	const [summary, setSummary] = useState("");
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState("");

	useEffect(() => {
		const sync = () => {
			setRequest(activePrompt);
			setSummary("");
			setError("");
			setLoading(false);
		};
		const unconfirmed = () => { if (!/^\/notorganic\/callback\/?$/i.test(window.location?.pathname ?? "") && !activePrompt?.emailConfirmation) void promptNotOrganicEmailConfirmation(); };
		window.addEventListener("keating:notorganic-prompt-changed", sync);
		window.addEventListener(EMAIL_UNCONFIRMED_EVENT, unconfirmed);
		return () => {
			window.removeEventListener("keating:notorganic-prompt-changed", sync);
			window.removeEventListener(EMAIL_UNCONFIRMED_EVENT, unconfirmed);
		};
	}, []);

	if (!request) return null;
	if (request.emailConfirmation) return <NotOrganicEmailConfirmPrompt key={`${request.id}:email`} request={request} />;
	const pack = getNotOrganicPack(request.packId ?? DEFAULT_NOTORGANIC_PACK_ID);

	const refreshSession = async () => {
		setLoading(true);
		setError("");
		try {
			const nextSummary = await connectNotOrganicPrompt(request);
			if (activePrompt?.id === request.id && nextSummary) setSummary(nextSummary);
		} catch (cause) {
			if (pendingEmailVerification() && activePrompt?.id === request.id) {
				activePrompt = { ...activePrompt, emailConfirmation: true };
				emitPromptChange();
				return;
			}
			if (activePrompt?.id === request.id) {
				setSummary("");
				setError(cause instanceof Error ? cause.message : "Sign-in could not open. Please try again.");
			}
		} finally {
			if (activePrompt?.id === request.id) setLoading(false);
		}
	};

	let connected = false;
	try { connected = !request.reconnect && !!notOrganicPublicClient()?.getSession(); } catch { /* Unavailable storage is signed out. */ }
	const canUseInvite = !connected && !request.packId && !request.requiredScopes?.length && !request.checkoutReturned;
	return <NotOrganicAccessPanel key={request.id} pack={request.packId ? pack : undefined}
		connected={connected} reconnect={request.reconnect} consent={connected && request.consent} loading={loading} summary={summary} error={error}
		creditContent={connected && (request.packId || request.checkoutReturned) ? <NotOrganicCreditRecovery initialPackId={request.packId} checkoutReturned={request.checkoutReturned} preserveMessage={false} onRetry={() => closeNotOrganicPrompt(true)} /> : undefined}
		onConnect={() => void refreshSession()}
		onUseInvite={canUseInvite ? () => {
			void import("../notorganic-provider/authorization-contract").then(({ inviteEntryHref }) => {
				if (activePrompt?.id === request.id) window.location.assign(inviteEntryHref(window.location.pathname + window.location.search));
			}).catch(() => {
				if (activePrompt?.id === request.id) setError("The invite page could not open. Please try again.");
			});
		} : undefined}
		onDismiss={() => closeNotOrganicPrompt(false)} />;
}

/** The confirm-email mode of the access prompt. */
function NotOrganicEmailConfirmPrompt({ request }: { request: NotOrganicPromptRequest }) {
	const pending = useMemo(() => pendingEmailVerification(), []);
	const client = useMemo(() => notOrganicPublicClient(), []);
	const api = useMemo(() => createEmailVerificationApi({ pending, client }), [pending, client]);
	const isCurrent = () => activePrompt?.id === request.id;
	const reauthorize = async () => {
		// Confirmation unblocks the portal's existing session; skip the account chooser.
		await beginNotOrganicAuthorization(pending?.returnTo ?? `${window.location.pathname}${window.location.search}`,
			request.requiredScopes, isCurrent, { selectAccount: false });
	};
	const resume = async () => {
		let session = null;
		try { session = client?.getSession() ?? null; } catch { /* Storage blocked. */ }
		if (!session) { clearPendingEmailVerification(); await reauthorize(); return; }
		// Renew now so the blocked request carries a credential issued after confirmation.
		if (!await client!.activeSession({ refresh: true })) { await reauthorize(); return; }
		clearPendingEmailVerification();
		if (isCurrent()) closeNotOrganicPrompt(true);
	};
	return <EmailConfirmSheet api={api}
		emailHint={pending?.verification?.emailHint}
		resendAvailableAt={pending?.verification?.resendAvailableAt}
		onConfirmed={resume}
		onContinueWithoutCode={resume}
		onDismiss={() => closeNotOrganicPrompt(false)} />;
}
