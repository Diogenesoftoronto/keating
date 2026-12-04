import { useState } from "react";
import { Field, TextInput } from "../design-system/kit";

export function NotOrganicInviteForm({ invite, confirmed, busy, onContinue }: {
	invite?: string;
	confirmed: boolean;
	busy: boolean;
	onContinue: (invite: string) => void;
}) {
	const [code, setCode] = useState(invite ?? "");
	const canEdit = !invite || !confirmed;
	return <>
		<h1 id="connection-title" className="notorganic-callback-title">{confirmed ? "Return to Keating" : "Use your Keating invite"}</h1>
		<p className="connection-message">
			{confirmed
				? "Continue with the Not Organic account you just confirmed. Your invite will carry over."
				: "Your invite gives you access to Keating’s hosted tutor. Continue with Not Organic to sign in or create an account. If your email still needs confirmation, follow the link Not Organic sends you to return to Keating."}
		</p>
		<form onSubmit={event => { event.preventDefault(); if (code.trim()) onContinue(code.trim()); }}>
			{canEdit && <Field label="Invite code">
				<TextInput autoComplete="off" required value={code} onChange={event => setCode(event.target.value)} />
			</Field>}
			<div className="connection-actions">
				<button type="submit" className="connection-primary" disabled={busy || !code.trim()}>
					{busy ? "Opening Not Organic…" : confirmed ? "Continue to Keating" : "Continue with Not Organic"}
				</button>
			</div>
		</form>
	</>;
}
