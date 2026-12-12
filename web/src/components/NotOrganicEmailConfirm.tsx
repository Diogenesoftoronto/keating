import { useCallback, useEffect, useId, useReducer, useRef, useState, type ClipboardEvent, type KeyboardEvent } from "react";
import {
	VERIFICATION_CODE_LENGTH,
	confirmEmailReducer,
	formatCountdown,
	initialConfirmEmailState,
	normalizeVerificationCode,
	plausibleEmail,
	secondsUntil,
	type ConfirmEmailEvent,
	type ConfirmEmailState,
	type VerificationReturn,
} from "@keating/learner-contracts";
import { css } from "../../styled-system/css";
import { Button, ButtonLink, Field, Note, Sheet, StatusDot, TextInput } from "../design-system/kit";
import { VerificationUnknownError, type EmailVerificationApi } from "../notorganic-provider/email-verification";

// ── Code input ───────────────────────────────────────────────────────────────

const cells = css({ display: "flex", gap: "0.2885rem", justifyContent: "center" });
const cell = css({
	width: "1.6346rem", height: "2.1154rem", minWidth: "0 !important", padding: "0 !important", textAlign: "center",
	font: "700 0.9615rem/1 var(--mono-display) !important", fontVariantNumeric: "tabular-nums", caretColor: "var(--green-deep)",
	"&[aria-invalid=true]": { borderColor: "var(--red) !important", borderWidth: "1.5px !important" },
	"&:disabled": { opacity: 0.6 },
	"@media (max-width: 380px)": { width: "1.3462rem", height: "1.8269rem" },
});

export function VerificationCodeInput({ value, onChange, onComplete, disabled, invalid, describedBy, autoFocus }: {
	value: string; onChange(code: string): void; onComplete?(code: string): void; disabled?: boolean; invalid?: boolean; describedBy?: string; autoFocus?: boolean;
}) {
	const inputs = useRef<(HTMLInputElement | null)[]>([]);
	const labelId = useId();
	const focus = (index: number) => inputs.current[Math.max(0, Math.min(VERIFICATION_CODE_LENGTH - 1, index))]?.focus();
	const commit = (next: string, focusIndex: number) => {
		const code = normalizeVerificationCode(next);
		onChange(code);
		focus(focusIndex);
		if (code.length === VERIFICATION_CODE_LENGTH) onComplete?.(code);
	};
	const replaceAt = (index: number, digits: string) => {
		const chars = value.padEnd(VERIFICATION_CODE_LENGTH, " ").split("");
		for (let offset = 0; offset < digits.length && index + offset < VERIFICATION_CODE_LENGTH; offset++) chars[index + offset] = digits[offset]!;
		// Codes fill left to right; a gap would make the value ambiguous.
		return chars.join("").replace(/\s.*$/u, "");
	};
	const onPaste = (index: number) => (event: ClipboardEvent<HTMLInputElement>) => {
		const digits = normalizeVerificationCode(event.clipboardData.getData("text"));
		if (!digits) return;
		event.preventDefault();
		const start = digits.length === VERIFICATION_CODE_LENGTH ? 0 : Math.min(index, value.length);
		commit(replaceAt(start, digits), start + digits.length);
	};
	const onKeyDown = (index: number) => (event: KeyboardEvent<HTMLInputElement>) => {
		if (event.key === "Backspace") {
			event.preventDefault();
			const target = value[index] ? index : index - 1;
			if (target < 0) return;
			commit(value.slice(0, target), target);
		} else if (event.key === "ArrowLeft") { event.preventDefault(); focus(index - 1); }
		else if (event.key === "ArrowRight") { event.preventDefault(); focus(Math.min(index + 1, value.length)); }
	};
	return <div role="group" aria-labelledby={labelId} aria-describedby={describedBy}>
		<span id={labelId} className="k-sr">Confirmation code, {VERIFICATION_CODE_LENGTH} digits</span>
		<div className={cells}>
			{Array.from({ length: VERIFICATION_CODE_LENGTH }, (_, index) => <TextInput key={index}
				ref={node => { inputs.current[index] = node; }}
				className={cell}
				value={value[index] ?? ""}
				inputMode="numeric"
				pattern="[0-9]*"
				maxLength={VERIFICATION_CODE_LENGTH}
				autoComplete={index === 0 ? "one-time-code" : "off"}
				autoFocus={autoFocus && index === Math.min(value.length, VERIFICATION_CODE_LENGTH - 1)}
				aria-label={`Digit ${index + 1} of ${VERIFICATION_CODE_LENGTH}`}
				aria-invalid={invalid || undefined}
				disabled={disabled}
				onFocus={event => {
					// Keep entry sequential: focusing past the first empty cell lands on it.
					if (index > value.length) focus(value.length);
					else event.currentTarget.select();
				}}
				onPaste={onPaste(index)}
				onKeyDown={onKeyDown(index)}
				onChange={event => {
					const digits = normalizeVerificationCode(event.currentTarget.value);
					if (!digits) return;
					// One-time-code autofill and mobile keyboards can deliver the whole code into one cell.
					if (digits.length >= VERIFICATION_CODE_LENGTH) { commit(digits, VERIFICATION_CODE_LENGTH - 1); return; }
					const digit = digits.slice(-1);
					commit(replaceAt(Math.min(index, value.length), digit), Math.min(index, value.length) + 1);
				}} />)}
		</div>
	</div>;
}

// ── Presentational view ──────────────────────────────────────────────────────

const stack = css({ display: "flex", flexDirection: "column", gap: "0.5769rem" });
const lead = css({ margin: 0, color: "var(--ink)", font: "0.625rem/1.5 var(--font-ui)" });
const address = css({ display: "flex", alignItems: "center", gap: "0.2885rem", flexWrap: "wrap", font: "600 0.601rem/1.4 var(--mono-body)", color: "var(--ink)", overflowWrap: "anywhere" });
const row = css({ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: "0.3846rem" });
const muted = css({ margin: 0, color: "var(--k-ink-faint)", font: "0.5288rem/1.45 var(--font-ui)" });
const alert = css({ margin: 0, color: "var(--red)", font: "0.5529rem/1.45 var(--font-ui)", overflowWrap: "anywhere" });
const success = css({ display: "flex", flexDirection: "column", alignItems: "center", gap: "0.3846rem", padding: "0.7692rem 0", textAlign: "center",
	"& b": { font: "700 0.7692rem/1.3 var(--mono-display)" } });
const successDot = css({ width: "0.5769rem !important", height: "0.5769rem !important" });
const link = css({ color: "var(--green-deep)", fontWeight: 600, textDecoration: "underline", textUnderlineOffset: "2px", _hover: { color: "var(--ink)" } });
const actions = css({ display: "flex", flexWrap: "wrap", justifyContent: "flex-end", gap: "0.3846rem" });

export interface EmailConfirmViewProps {
	state: ConfirmEmailState;
	now: number;
	onCode(code: string): void;
	onSubmit(code?: string): void;
	onResend(): void;
	onChangeStart(): void;
	onChangeCancel(): void;
	onChangeSubmit(email: string): void;
	onCheckAgain(): void;
	onContinue(): void;
	onDismiss(): void;
	checking?: boolean;
	continuing?: boolean;
}

export function EmailConfirmView(props: EmailConfirmViewProps) {
	const { state, now } = props;
	const descriptionId = useId();
	const errorId = useId();
	const [email, setEmail] = useState("");
	const wait = secondsUntil(state.resendAvailableAt, now);
	const busy = state.phase === "submitting" || state.phase === "saving";

	if (state.phase === "confirmed") {
		return <div className={stack}>
			<div className={success} role="status">
				<StatusDot tone="ok" className={successDot} />
				<b>Email confirmed</b>
				<p className={muted}>{props.continuing ? "Picking up where you left off…" : "You’re all set. Keating will pick up where you left off."}</p>
			</div>
			<div className={actions}>
				<Button variant="primary" autoFocus busy={props.continuing} onClick={props.onContinue}>Continue</Button>
			</div>
		</div>;
	}

	if (state.phase === "changing" || state.phase === "saving") {
		const valid = plausibleEmail(email);
		return <form className={stack} noValidate onSubmit={event => { event.preventDefault(); if (valid && !busy) props.onChangeSubmit(email.trim()); }}>
			<p className={lead}>We’ll send a new code to this address. Your Not Organic account email changes once you confirm it.</p>
			<Field label="Email address" error={state.error}>
				<TextInput type="email" name="email" autoComplete="email" autoFocus required value={email} disabled={busy}
					onChange={event => setEmail(event.currentTarget.value)} />
			</Field>
			<div className={actions}>
				<Button variant="ghost" onClick={props.onChangeCancel} disabled={busy}>Cancel</Button>
				<Button variant="primary" type="submit" busy={state.phase === "saving"} disabled={!valid}>Send code</Button>
			</div>
		</form>;
	}

	const errored = !!state.error;
	return <div className={stack}>
		<p id={descriptionId} className={lead}>
			{state.canUseCode ? "Enter the 6-digit code we emailed you." : "Open the confirmation email from Not Organic and follow its link."}
		</p>
		{state.emailHint && <div className={address}>
			<StatusDot tone="warn" label="Unconfirmed" />
			<span>{state.emailHint}</span>
		</div>}
		{state.canUseCode && <VerificationCodeInput value={state.code} autoFocus disabled={busy} invalid={state.errorKind === "invalid"}
			describedBy={errored ? `${descriptionId} ${errorId}` : descriptionId}
			onChange={props.onCode} onComplete={props.onSubmit} />}
		{state.phase === "submitting" && <p className={muted} role="status">Checking code…</p>}
		{errored && <p id={errorId} className={alert} role="alert">{state.error}{state.supportId ? <> Reference: <code>{state.supportId}</code></> : null}</p>}
		{state.notice && !errored && <p className={muted} role="status">{state.notice}</p>}
		{state.canUseCode && <div className={row}>
			<Button variant="line" size="sm" onClick={props.onResend} disabled={wait > 0 || busy} busy={state.resending}>
				{wait > 0 ? `Resend code in ${formatCountdown(wait)}` : "Resend code"}
			</Button>
			<Button variant="line" size="sm" onClick={props.onChangeStart} disabled={busy}>Change address</Button>
		</div>}
		<Note glyph="message">
			{state.portalUrl
				? <>Prefer a link? <a className={link} href={state.portalUrl}>Open the confirmation page</a>. You’ll come back here when you’re done.</>
				: "Can’t find it? Check spam or promotions. Codes expire after a while, so ask for a new one if it’s old."}
		</Note>
		<div className={actions}>
			<Button variant="ghost" onClick={props.onDismiss}>Not now</Button>
			{state.canUseCode
				? <Button variant="outline" onClick={props.onCheckAgain} busy={props.checking} disabled={busy}>I’ve confirmed</Button>
				: <Button variant="primary" autoFocus onClick={props.onCheckAgain} busy={props.checking || props.continuing}>I’ve confirmed, continue</Button>}
			{state.canUseCode && <Button variant="primary" onClick={() => props.onSubmit()} busy={state.phase === "submitting"} disabled={state.code.length !== VERIFICATION_CODE_LENGTH}>Confirm</Button>}
		</div>
	</div>;
}

// ── Controller ───────────────────────────────────────────────────────────────

const AUTO_CONTINUE_MS = 1_200;

export function useConfirmEmail(api: EmailVerificationApi, initial: { emailHint?: string; resendAvailableAt?: number; portalReturn?: VerificationReturn | null }) {
	const [state, dispatchRaw] = useReducer(confirmEmailReducer, undefined, () => {
		const base = initialConfirmEmailState({
			verification: { ...(initial.emailHint ? { emailHint: initial.emailHint } : {}), ...(initial.resendAvailableAt ? { resendAvailableAt: initial.resendAvailableAt } : {}) },
			canUseCode: api.canUseCode,
			...(api.portalUrl ? { portalUrl: api.portalUrl } : {}),
		});
		return initial.portalReturn ? confirmEmailReducer(base, { type: "portal-return", result: initial.portalReturn }) : base;
	});
	const stateRef = useRef(state);
	stateRef.current = state;
	const mounted = useRef(true);
	useEffect(() => () => { mounted.current = false; }, []);
	const dispatch = useCallback((event: ConfirmEmailEvent) => { if (mounted.current) dispatchRaw(event); }, []);
	const [checking, setChecking] = useState(false);
	const [now, setNow] = useState(() => Date.now());

	// Tick only while a countdown is visible.
	useEffect(() => {
		if (secondsUntil(state.resendAvailableAt, Date.now()) <= 0) return;
		const timer = setInterval(() => setNow(Date.now()), 1_000);
		return () => clearInterval(timer);
	}, [state.resendAvailableAt]);

	const fail = useCallback((cause: unknown, fallback: string) => {
		dispatch({ type: "unknown", message: cause instanceof VerificationUnknownError || cause instanceof Error ? cause.message : fallback });
	}, [dispatch]);

	// Refresh the masked address and resend timer once; an account confirmed elsewhere skips straight to success.
	useEffect(() => {
		if (!api.canUseCode) return;
		api.status().then(status => dispatch({ type: "status", status })).catch(() => undefined);
	}, [api, dispatch]);

	const submit = useCallback((code?: string) => {
		const current = stateRef.current;
		const value = code ?? current.code;
		if (current.phase !== "entering" || value.length !== VERIFICATION_CODE_LENGTH) return;
		if (code) dispatch({ type: "code", value: code });
		dispatch({ type: "submit" });
		api.confirm(value).then(outcome => dispatch({ type: "confirm-result", outcome }))
			.catch(cause => fail(cause, "We couldn’t check that code. Try again."));
	}, [api, dispatch, fail]);

	return {
		state, now, checking,
		code: (value: string) => dispatch({ type: "code", value }),
		submit,
		resend: () => {
			if (stateRef.current.resending) return;
			dispatch({ type: "resend" });
			api.resend().then(outcome => { dispatch({ type: "resend-result", outcome }); setNow(Date.now()); })
				.catch(cause => { dispatch({ type: "resend-result", outcome: { kind: "failed", message: cause instanceof Error ? cause.message : "We couldn’t send a new code." } }); });
		},
		changeStart: () => dispatch({ type: "change-start" }),
		changeCancel: () => dispatch({ type: "change-cancel" }),
		changeSubmit: (email: string) => {
			dispatch({ type: "change-submit" });
			api.changeEmail(email).then(result => dispatch(result.ok
				? { type: "change-result", ok: true, email, ...(result.resendAvailableAt ? { resendAvailableAt: result.resendAvailableAt } : {}) }
				: { type: "change-result", ok: false, message: result.message }))
				.catch(cause => fail(cause, "We couldn’t change the address. Try again."));
		},
		checkAgain: async () => {
			setChecking(true);
			try {
				const status = await api.status();
				dispatch({ type: "status", status });
				if (!status.confirmed) dispatch({ type: "unknown", message: "We haven’t seen a confirmation yet. Enter the code, or use the link in the email." });
			} catch (cause) {
				fail(cause, "We couldn’t check your confirmation just now.");
			} finally {
				if (mounted.current) setChecking(false);
			}
		},
	};
}

export interface EmailConfirmSheetProps {
	api: EmailVerificationApi;
	emailHint?: string;
	resendAvailableAt?: number;
	portalReturn?: VerificationReturn | null;
	/** Resume the action that was blocked; called once after success. */
	onConfirmed(): Promise<void> | void;
	/** Without a ticket or session the code flow is unavailable; continue by re-authorizing. */
	onContinueWithoutCode(): Promise<void> | void;
	onDismiss(): void;
}

export function EmailConfirmSheet({ api, emailHint, resendAvailableAt, portalReturn, onConfirmed, onContinueWithoutCode, onDismiss }: EmailConfirmSheetProps) {
	const flow = useConfirmEmail(api, { emailHint, resendAvailableAt, portalReturn });
	const [continuing, setContinuing] = useState(false);
	const [error, setError] = useState<string>();
	const resumed = useRef(false);
	const resume = useCallback(async (action: () => Promise<void> | void) => {
		if (resumed.current) return;
		resumed.current = true;
		setContinuing(true);
		setError(undefined);
		try {
			await action();
		} catch (cause) {
			resumed.current = false;
			setError(cause instanceof Error ? cause.message : "Keating couldn’t continue. Try again.");
		} finally {
			setContinuing(false);
		}
	}, []);

	useEffect(() => {
		if (flow.state.phase !== "confirmed") return;
		const timer = setTimeout(() => void resume(onConfirmed), AUTO_CONTINUE_MS);
		return () => clearTimeout(timer);
	}, [flow.state.phase, onConfirmed, resume]);

	return <Sheet open onClose={onDismiss} title={flow.state.phase === "confirmed" ? "You’re confirmed" : "Confirm your email"}
		description={flow.state.phase === "confirmed" ? undefined : "Not Organic needs to confirm your email before Keating can use your account."}>
		<EmailConfirmView state={flow.state} now={flow.now} checking={flow.checking} continuing={continuing}
			onCode={flow.code} onSubmit={code => flow.submit(code)} onResend={flow.resend}
			onChangeStart={flow.changeStart} onChangeCancel={flow.changeCancel} onChangeSubmit={flow.changeSubmit}
			onCheckAgain={() => api.canUseCode ? void flow.checkAgain() : void resume(onContinueWithoutCode)}
			onContinue={() => void resume(onConfirmed)} onDismiss={onDismiss} />
		{error && <p role="alert" className={alert}>{error}</p>}
	</Sheet>;
}
