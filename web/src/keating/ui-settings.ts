import { DEFAULT_IMAGE_GENERATOR_ID, isImageGeneratorId, type ImageGeneratorId } from "../lib/image-generators";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import { subscribeLocalSetting } from "./local-setting";
import { DEFAULT_SOUND_SETTINGS, normalizeSoundSettings, type SoundSettings } from "./sound/settings";
export {
	addCustomModel,
	addRecentModel,
	getRecentModels,
	loadModelPrefs,
	removeCustomModel,
	type SavedModel,
	subscribeModelPrefs,
	toggleProviderVisibility,
} from "./model-prefs";

export type ReasoningLevel = ThinkingLevel;
export type AnimationRenderer = "hyperframes";
export type UiFontFamily = "roboto" | "space-mono" | "jetbrains-mono";
export type ReplyPacing = "fast-slow" | "reviewed";
export type ShareLinkMode = "portable-short" | "compressed-hash" | "local-short";

export interface KeatingUiSettings {
	visualEffects: boolean;
	showToolUi: boolean;
	showModelPicker: boolean;
	/** Explicit opt-in for chat review receipts and technical traces. */
	showDeveloperDetails: boolean;
	autoOpenArtifacts: boolean;
	limitInlineArtifactPreviews: boolean;
	showRawErrors: boolean;
	showReasoning: boolean;
	autoExpandReasoning: boolean;
	reasoningLevel: ReasoningLevel;
	animationRenderer: AnimationRenderer;
	replyTypeface: "serif" | "sans" | "mono";
	fontFamily: UiFontFamily;
	shareLinkMode: ShareLinkMode;
	shareWarningAcknowledged: boolean;
	trajectoryShareWarningAcknowledged: boolean;
	alternativeResponseChance: number;
	userProfileImage: string | null;
	imageGenerator: ImageGeneratorId;
	imageModel: string;
	imageSize: string;
	imageQuality: string;
	localImageBaseUrl: string;
	webSearch: "auto" | "off";
	/** Tutor study-plan revisions apply immediately, or wait for the learner's Accept. */
	planChanges: "autonomous" | "approval";
	/**
	 * Off by default: the judgement model picks each turn's thinking level up to
	 * high. On restores the learner's own Reasoning control as the ceiling.
	 */
	manualReasoning: boolean;
	/**
	 * "fast-slow" (default): simple turns answer at once from a fast model and a
	 * background check posts any correction, sources or activity as a follow-up.
	 * "reviewed" waits for planning and draft review before every reply.
	 * Turns that must stay reviewed (open activities, practice, answers) always do.
	 */
	replyPacing: ReplyPacing;
	/** "provider/model" for the fast reply; empty uses the learner's selected model. */
	fastModel: string;
	/** "provider/model" for background follow-up work; empty uses the learner's selected model. */
	slowModel: string;
	/** Thinking level for background follow-up work. */
	slowReasoning: "medium" | "high";
	/** Mute, volumes and what plays, for every sound Keating makes by itself. */
	sound: SoundSettings;
	/**
	 * Opt-in consent to send sanitized crash diagnostics to Keating. Off until
	 * the learner agrees, and revocable at any time.
	 */
	diagnosticsReporting: boolean;
}

export const DEFAULT_UI_SETTINGS: KeatingUiSettings = {
	// Tool call cards stay out of the transcript until the learner asks for them.
	visualEffects: true,
	showToolUi: false,
	showModelPicker: false,
	showDeveloperDetails: false,
	autoOpenArtifacts: true,
	limitInlineArtifactPreviews: true,
	showRawErrors: false,
	showReasoning: true,
	autoExpandReasoning: false,
	reasoningLevel: "medium",
	animationRenderer: "hyperframes",
	replyTypeface: "serif",
	fontFamily: "jetbrains-mono",
	shareLinkMode: "portable-short",
	shareWarningAcknowledged: false,
	trajectoryShareWarningAcknowledged: false,
	alternativeResponseChance: 0.01,
	userProfileImage: null,
	imageGenerator: DEFAULT_IMAGE_GENERATOR_ID,
	imageModel: "",
	imageSize: "",
	imageQuality: "",
	localImageBaseUrl: "",
	webSearch: "auto",
	planChanges: "autonomous",
	manualReasoning: false,
	replyPacing: "fast-slow",
	fastModel: "",
	slowModel: "",
	slowReasoning: "medium",
	sound: DEFAULT_SOUND_SETTINGS,
	diagnosticsReporting: false,
};

type FontStack = {
	sans: string;
	serif: string;
	mono: string;
};

const FONT_STACKS: Record<UiFontFamily, FontStack> = {
	roboto: {
		sans: '"Roboto", "Segoe UI", Arial, sans-serif',
		serif: 'Georgia, Cambria, "Times New Roman", Times, serif',
		mono: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
	},
	"space-mono": {
		sans: '"Space Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
		serif: '"Space Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
		mono: '"Space Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
	},
	"jetbrains-mono": {
		sans: '"JetBrains Mono", ui-monospace, "Cascadia Mono", Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
		serif: '"JetBrains Mono", ui-monospace, "Cascadia Mono", Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
		mono: '"JetBrains Mono", ui-monospace, "Cascadia Mono", Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
	},
};

const STORAGE_KEY = "keating_ui_settings";
const UI_SETTINGS_SCHEMA_VERSION = 3;
const SETTINGS_CHANGED_EVENT = "keating:ui-settings-changed";
type LegacyGroundingKey = `${"google"}${"Grounding"}`;
const LEGACY_GOOGLE_GROUNDING_KEY = ("google" + "Grounding") as LegacyGroundingKey;

export const FONT_FAMILY_OPTIONS: Array<{
	value: UiFontFamily;
	label: string;
	description: string;
}> = [
	{
		value: "roboto",
		label: "Roboto",
		description: "Clean sans serif default for the app UI.",
	},
	{
		value: "space-mono",
		label: "Space Mono",
		description: "Retro monospace styling for the entire app.",
	},
	{
		value: "jetbrains-mono",
		label: "JetBrains Mono",
		description: "Terminal monospace matching the Keating brand reference.",
	},
];

export const SHARE_LINK_MODE_OPTIONS: Array<{
	value: ShareLinkMode;
	label: string;
	description: string;
	public: boolean;
}> = [
	{
		value: "portable-short",
		label: "Portable short",
		description: "Short links that work across browsers when share storage is available.",
		public: true,
	},
	{
		value: "compressed-hash",
		label: "Compressed snapshot",
		description: "Embeds the session snapshot in the URL for server-free sharing.",
		public: true,
	},
	{
		value: "local-short",
		label: "Local short",
		description: "Shortest links, available from this browser's cache only.",
		public: false,
	},
];

function normalizeShareLinkMode(value: unknown): ShareLinkMode {
	return value === "compressed-hash" || value === "local-short" || value === "portable-short"
		? value
		: DEFAULT_UI_SETTINGS.shareLinkMode;
}

// Modes that make the session readable by anyone who receives the link. Both
// `portable-short` (session uploaded to the share server) and `compressed-hash`
// (session snapshot embedded in the URL) expose the transcript publicly. Only
// `local-short` keeps the data in this browser's cache, so it is not publicly
// resolvable by a recipient.
export function shareModeExposesDataPublicly(mode: ShareLinkMode): boolean {
	return mode === "portable-short" || mode === "compressed-hash";
}

function normalizeAlternativeResponseChance(value: unknown): number {
	const numeric = typeof value === "number" ? value : Number(value);
	if (!Number.isFinite(numeric)) return DEFAULT_UI_SETTINGS.alternativeResponseChance;
	return Math.max(0, Math.min(1, numeric));
}

type LegacyUiSettingsInput = Partial<KeatingUiSettings>
	& Partial<Record<LegacyGroundingKey, "auto" | "off">>
	& { schemaVersion?: number; flashcardSoundEnabled?: boolean };

function normalizeSettings(value: LegacyUiSettingsInput | null): KeatingUiSettings {
	const webSearch =
		value?.webSearch === "off" || (value?.webSearch === undefined && value?.[LEGACY_GOOGLE_GROUNDING_KEY] === "off")
			? "off"
			: DEFAULT_UI_SETTINGS.webSearch;

	return {
		visualEffects: value?.visualEffects !== false,
		showToolUi: value?.showToolUi ?? DEFAULT_UI_SETTINGS.showToolUi,
		showModelPicker: value?.showModelPicker === true,
		showDeveloperDetails: value?.showDeveloperDetails === true,
		autoOpenArtifacts: value?.autoOpenArtifacts ?? DEFAULT_UI_SETTINGS.autoOpenArtifacts,
		limitInlineArtifactPreviews: value?.limitInlineArtifactPreviews ?? DEFAULT_UI_SETTINGS.limitInlineArtifactPreviews,
		showRawErrors: value?.showRawErrors ?? DEFAULT_UI_SETTINGS.showRawErrors,
		showReasoning: value?.showReasoning ?? DEFAULT_UI_SETTINGS.showReasoning,
		autoExpandReasoning: value?.autoExpandReasoning === true,
		reasoningLevel: value?.reasoningLevel ?? DEFAULT_UI_SETTINGS.reasoningLevel,
		animationRenderer: "hyperframes",
		replyTypeface: value?.replyTypeface === "mono" || value?.replyTypeface === "sans" ? value.replyTypeface : "serif",
		fontFamily:
			value?.fontFamily === "space-mono" || value?.fontFamily === "roboto" || value?.fontFamily === "jetbrains-mono"
				? value.fontFamily
				: DEFAULT_UI_SETTINGS.fontFamily,
		shareLinkMode: normalizeShareLinkMode(value?.shareLinkMode),
		shareWarningAcknowledged: value?.shareWarningAcknowledged === true,
		trajectoryShareWarningAcknowledged: value?.trajectoryShareWarningAcknowledged === true,
		// Older builds shipped either 5% or 0% as automatic defaults. Version 3
		// makes comparisons deliberately rare at 1%, while preserving every other
		// explicitly chosen probability.
		alternativeResponseChance:
			value?.schemaVersion !== UI_SETTINGS_SCHEMA_VERSION
				&& (value?.alternativeResponseChance === 0.05 || value?.alternativeResponseChance === 0)
				? DEFAULT_UI_SETTINGS.alternativeResponseChance
				: normalizeAlternativeResponseChance(value?.alternativeResponseChance),
		userProfileImage: typeof value?.userProfileImage === "string" && value.userProfileImage.startsWith("data:image/") ? value.userProfileImage : DEFAULT_UI_SETTINGS.userProfileImage,
		imageGenerator: isImageGeneratorId(value?.imageGenerator) ? value.imageGenerator : DEFAULT_UI_SETTINGS.imageGenerator,
		imageModel: typeof value?.imageModel === "string" ? value.imageModel : DEFAULT_UI_SETTINGS.imageModel,
		imageSize: typeof value?.imageSize === "string" ? value.imageSize : DEFAULT_UI_SETTINGS.imageSize,
		imageQuality: typeof value?.imageQuality === "string" ? value.imageQuality : DEFAULT_UI_SETTINGS.imageQuality,
		localImageBaseUrl: typeof value?.localImageBaseUrl === "string" ? value.localImageBaseUrl : DEFAULT_UI_SETTINGS.localImageBaseUrl,
		webSearch,
		planChanges: value?.planChanges === "approval" ? "approval" : DEFAULT_UI_SETTINGS.planChanges,
		manualReasoning: value?.manualReasoning === true,
		// Existing learners get fast/slow too; only an explicit opt-out keeps the reviewed pipeline.
		replyPacing: value?.replyPacing === "reviewed" ? "reviewed" : DEFAULT_UI_SETTINGS.replyPacing,
		fastModel: typeof value?.fastModel === "string" ? value.fastModel.trim() : DEFAULT_UI_SETTINGS.fastModel,
		slowModel: typeof value?.slowModel === "string" ? value.slowModel.trim() : DEFAULT_UI_SETTINGS.slowModel,
		slowReasoning: value?.slowReasoning === "high" ? "high" : DEFAULT_UI_SETTINGS.slowReasoning,
		sound: normalizeSoundSettings(value?.sound, value?.flashcardSoundEnabled),
		// Diagnostic reporting is consent-gated: only an explicit true turns it on.
		diagnosticsReporting: value?.diagnosticsReporting === true,
	};
}

export function applyKeatingUiTypography(fontFamily: UiFontFamily) {
	if (typeof document === "undefined") return;
	const stacks = FONT_STACKS[fontFamily] ?? FONT_STACKS.roboto;
	const root = document.documentElement;
	root.setAttribute("data-reply-typeface", loadKeatingUiSettings().replyTypeface);
	root.style.setProperty("--font-sans", stacks.sans);
	root.style.setProperty("--font-serif", stacks.serif);
	root.style.setProperty("--font-mono", stacks.mono);
}

export function loadKeatingUiSettings(): KeatingUiSettings {
	try {
		// Inside the try, because where a browser blocks storage even this check throws.
		if (typeof localStorage === "undefined") return DEFAULT_UI_SETTINGS;
		const raw = localStorage.getItem(STORAGE_KEY);
		if (!raw) return DEFAULT_UI_SETTINGS;
		return normalizeSettings(JSON.parse(raw) as LegacyUiSettingsInput);
	} catch (error) {
		console.warn("Failed to load Keating UI settings:", error);
		return DEFAULT_UI_SETTINGS;
	}
}

export function saveKeatingUiSettings(next: KeatingUiSettings) {
	const normalized = normalizeSettings(next);
	if (typeof document !== "undefined") document.documentElement.dataset.replyTypeface = normalized.replyTypeface;
	try {
		localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...normalized, schemaVersion: UI_SETTINGS_SCHEMA_VERSION }));
	} catch (error) {
		console.warn("Failed to save Keating UI settings:", error);
	}
	window.dispatchEvent(new CustomEvent<KeatingUiSettings>(SETTINGS_CHANGED_EVENT, { detail: normalized }));
}

export function subscribeKeatingUiSettings(callback: (settings: KeatingUiSettings) => void) {
	return subscribeLocalSetting({ event: SETTINGS_CHANGED_EVENT, load: loadKeatingUiSettings, key: STORAGE_KEY }, callback);
}
