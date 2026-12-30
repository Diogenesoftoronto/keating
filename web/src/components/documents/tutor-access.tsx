import { useEffect, useState, type ReactNode } from "react";
import { getAppStorage } from "../../keating/app-storage";
import { hasNotOrganicProductSession, promptNotOrganicAccess } from "../NotOrganicAccessPromptDialog";
import { KeatingApiKeyPromptDialog, promptKeatingApiKey } from "../KeatingApiKeyPromptDialog";

/** Model providers a learner can use with a key of their own. */
const PROVIDERS = [["openai", "OpenAI"], ["google", "Google"], ["inception", "Inception"]] as const;

/** "account", or the provider whose key is on this device; empty when neither is there, undefined until that is known. */
export type TutorAccess = string | undefined;

/** Whether this learner can talk to the tutor. Reading never needs it. */
export function useTutorAccess(): [access: TutorAccess, grant: (access: string) => void] {
	const [access, setAccess] = useState<TutorAccess>();
	useEffect(() => {
		void (async () => {
			if (await hasNotOrganicProductSession()) return "account";
			const keys = getAppStorage().providerKeys;
			for (const [provider] of PROVIDERS) if (await keys.get(provider)) return provider;
			return "";
		})().catch(() => "").then((found) => setAccess((current) => current || found));
	}, []);
	return [access, setAccess];
}

/** Signing in leaves the page. What was about to be asked waits in this tab for the page to come back. */
const WAITING = "keating:asked-before-sign-in";
const WAITS = 30 * 60_000;

function wait(request: unknown): void {
	try { sessionStorage.setItem(WAITING, JSON.stringify({ page: window.location.pathname, at: Date.now(), request })); } catch { /* It has to be asked again. */ }
}

function stopWaiting(): void {
	try { sessionStorage.removeItem(WAITING); } catch { /* Nothing could wait there. */ }
}

/** Set when the learner went from this page to sign in: the conversation opens again, with what they had asked. */
export function useAskedBefore<T>(): { request?: T } | undefined {
	const [asked] = useState(() => {
		try {
			const kept = JSON.parse(sessionStorage.getItem(WAITING) ?? "null") as { page: string; at: number; request?: T } | null;
			return kept?.page === window.location.pathname && Date.now() - kept.at < WAITS ? { request: kept.request } : undefined;
		} catch { return undefined; }
	});
	useEffect(() => { if (asked) stopWaiting(); }, [asked]);
	return asked;
}

/** The two ways to get a tutor, shown where the conversation will be. `request` is what they asked just now, if anything. */
export function TutorAccessPrompt({ title, children, request, grant }: { title: string; children: ReactNode; request?: unknown; grant(access: string): void }) {
	const [keys, setKeys] = useState(false);
	const signIn = async () => {
		wait(request);
		const signedIn = await promptNotOrganicAccess({ allowSignIn: true });
		// They never left, so the page still holds what they asked.
		stopWaiting();
		if (signedIn && await hasNotOrganicProductSession()) grant("account");
	};
	return <div className="rd-sign"><h2>{title}</h2>
		<p>{children}</p>
		<button type="button" onClick={() => void signIn()}>Sign in with Not Organic</button>
		<button type="button" aria-expanded={keys} onClick={() => setKeys(!keys)}>Use my own API key</button>
		{keys && PROVIDERS.map(([id, name]) => <button type="button" key={id} onClick={async () => { if (await promptKeatingApiKey(id)) grant(id); }}>{name}</button>)}
		<KeatingApiKeyPromptDialog />
	</div>;
}
