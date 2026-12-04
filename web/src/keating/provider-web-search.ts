import { GPT_6_LUNA_PROFILE } from "@keating/runtime-config";
import type { Api, Model } from "@earendil-works/pi-ai";
import { negotiateProviderCapabilities } from "./providers";
import type { SearchRoute } from "./search";
import { loadKeatingUiSettings } from "./ui-settings";
import { isNotOrganicFeatureEnabled, notOrganicPublicClient } from "../notorganic-provider";

function enabled(hasApiKey: boolean): boolean {
	return hasApiKey && loadKeatingUiSettings().webSearch !== "off";
}

function isGoogleModel(model: Model<Api>): boolean {
	return model.provider === "google"
		&& model.api === "google-generative-ai"
		&& /^gemini-(?:2(?:\.0|\.5)|3|3\.1|3\.5)/.test(model.id);
}

function hasGoogleSearch(payload: any): boolean {
	return Array.isArray(payload?.config?.tools)
		&& payload.config.tools.some((tool: any) => tool?.googleSearch || tool?.google_search);
}

export function applyGoogleSearchGrounding(payload: unknown, model: Model<Api>, hasApiKey: boolean): unknown | undefined {
	if (!enabled(hasApiKey) || !isGoogleModel(model)) return undefined;
	const params = payload as any;
	const existingTools = Array.isArray(params?.config?.tools) ? params.config.tools : [];
	// Gemini 2.x rejects Google grounding combined with function declarations.
	if (existingTools.length > 0 && !/^gemini-3/.test(model.id)) return undefined;
	if (hasGoogleSearch(params)) return undefined;
	return { ...params, config: { ...(params?.config ?? {}), tools: [...existingTools, { googleSearch: {} }] } };
}

export function isCodexSearchModel(model: Model<Api>): boolean {
	return model.provider === "openai-codex" && model.api === "openai-codex-responses";
}

function isOpenAiModel(model: Model<Api>): boolean {
	if (isCodexSearchModel(model)) return true;
	return model.provider === "openai"
		&& model.api === "openai-responses"
		&& !/codex/.test(model.id)
		&& (model.id === GPT_6_LUNA_PROFILE.id || /^(gpt-4o|gpt-4\.1|gpt-5|o[1345])/.test(model.id));
}

function openAiToolType(model: Model<Api>): "web_search" | "web_search_preview" {
	return model.id === GPT_6_LUNA_PROFILE.id || /^(gpt-5|o3|o4|o5)/.test(model.id) ? "web_search" : "web_search_preview";
}

function hasHostedSearch(params: any): boolean {
	return Array.isArray(params?.tools)
		&& params.tools.some((tool: any) => typeof tool?.type === "string" && tool.type.startsWith("web_search"));
}

export function applyOpenAiWebSearch(payload: unknown, model: Model<Api>, hasApiKey: boolean): unknown | undefined {
	if (!enabled(hasApiKey) || !isOpenAiModel(model)) return undefined;
	const params = payload as any;
	if (hasHostedSearch(params)) return undefined;
	const tools = Array.isArray(params?.tools) ? params.tools : [];
	return { ...params, tools: [...tools, isCodexSearchModel(model) ? { type: "web_search", external_web_access: true } : { type: openAiToolType(model) }] };
}

function isAnthropicModel(model: Model<Api>): boolean {
	return model.provider === "anthropic"
		&& model.api === "anthropic-messages"
		&& /^claude-(?:3-5|3-7|sonnet-[45]|opus-[45]|haiku-[45]|fable-)/.test(model.id);
}

export function applyAnthropicWebSearch(payload: unknown, model: Model<Api>, hasApiKey: boolean): unknown | undefined {
	if (!enabled(hasApiKey) || !isAnthropicModel(model)) return undefined;
	const params = payload as any;
	if (hasHostedSearch(params)) return undefined;
	const tools = Array.isArray(params?.tools) ? params.tools : [];
	return { ...params, tools: [...tools, { type: "web_search_20250305", name: "web_search" }] };
}

/**
 * Resolve hosted search versus Keating's client adapter. This describes the
 * route only; adapter execution happens outside provider request payloads.
 *
 * Hosted Auto keeps search on the signed-in account. Models on deployments
 * without Not Organic can use their provider's native search.
 */
export function resolveProviderWebSearchRoute(
	model: Model<Api>,
	hasApiKey: boolean,
): SearchRoute {
	if (model.provider !== "browser" && isNotOrganicFeatureEnabled() && notOrganicPublicClient()
		&& loadKeatingUiSettings().webSearch !== "off") {
		return {
			provider: model.provider, modelId: model.id, kind: "client-adapter",
			tool: "client-web-search", citationKind: "tool-results", providerNative: false,
		};
	}
	const negotiation = negotiateProviderCapabilities(model, {
		webSearch: true,
		citations: true,
		allowAdapters: true,
	});
	const available = enabled(hasApiKey);
	const nativeSupported = negotiation.webSearch === "native" && (
		(negotiation.searchTool === "google-search-grounding" && isGoogleModel(model))
		|| (negotiation.searchTool === "openai-web-search" && isOpenAiModel(model))
		|| (negotiation.searchTool === "anthropic-web-search" && isAnthropicModel(model))
	);
	const kind = !available
		? "unavailable"
		: nativeSupported
			? "native"
			: negotiation.webSearch === "native" || negotiation.webSearch === "adapter"
				? "client-adapter"
				: "unavailable";
	return {
		provider: model.provider,
		modelId: model.id,
		kind,
		tool: kind === "native"
			? negotiation.searchTool
			: kind === "client-adapter" ? "client-web-search" : undefined,
		citationKind: kind === "native"
			? negotiation.capabilities.citationKind
			: kind === "client-adapter" ? "tool-results" : undefined,
		providerNative: kind === "native",
	};
}

/** Whether the selected chat model needs Keating's cross-provider search tool. */
export function shouldExposeClientWebSearch(model: Model<Api>): boolean {
	if (model.provider === "browser") return false;
	const route = resolveProviderWebSearchRoute(model, true);
	return route.kind === "client-adapter"
		// Gemini 2.x supports grounding in isolation, but rejects it alongside
		// Keating's function tools. Let the separate search request ground instead.
		|| (route.kind === "native" && isGoogleModel(model) && !/^gemini-3/.test(model.id));
}

export function canObserveNativeSearch(api: Api): api is "openai-responses" | "openai-codex-responses" | "anthropic-messages" {
	return api === "openai-responses" || api === "openai-codex-responses" || api === "anthropic-messages";
}

/** Add the active provider's hosted search tool without disturbing app tools. */
export function applyProviderWebSearch(payload: unknown, model: Model<Api>, hasApiKey: boolean): unknown | undefined {
	const route = resolveProviderWebSearchRoute(model, hasApiKey);
	switch (route.tool) {
		case "google-search-grounding": return applyGoogleSearchGrounding(payload, model, hasApiKey);
		case "openai-web-search": return applyOpenAiWebSearch(payload, model, hasApiKey);
		case "anthropic-web-search": return applyAnthropicWebSearch(payload, model, hasApiKey);
		// Client adapters are app tools; never pretend they are provider-hosted
		// by injecting them into an unknown provider's request payload.
		case "client-web-search":
		default: return undefined;
	}
}
