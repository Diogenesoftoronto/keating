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

/** The two ways to get a tutor, shown where the conversation will be. */
export function TutorAccessPrompt({ title, children, grant }: { title: string; children: ReactNode; grant(access: string): void }) {
	const [keys, setKeys] = useState(false);
	return <div className="rd-sign"><h2>{title}</h2>
		<p>{children}</p>
		<button type="button" onClick={async () => { if (await promptNotOrganicAccess({ allowSignIn: true }) && await hasNotOrganicProductSession()) grant("account"); }}>Sign in with Not Organic</button>
		<button type="button" aria-expanded={keys} onClick={() => setKeys(!keys)}>Use my own API key</button>
		{keys && PROVIDERS.map(([id, name]) => <button type="button" key={id} onClick={async () => { if (await promptKeatingApiKey(id)) grant(id); }}>{name}</button>)}
		<KeatingApiKeyPromptDialog />
	</div>;
}
