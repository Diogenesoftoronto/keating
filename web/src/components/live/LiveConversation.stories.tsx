import type { Meta, StoryObj } from "@storybook/react-vite";
import { createRef, useRef, useState, type ComponentProps } from "react";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";

import { css } from "../../../styled-system/css";
import { IconButton } from "../../design-system/kit";
import { liveModelsFor } from "../../keating/live-models";
import { emptyLiveTranscript, type LiveTranscriptState } from "../../keating/live-transcript";
import { readLiveBoardCard, type LiveBoardCard } from "../../keating/live-board";
import type { LiveFailure } from "../../keating/live-errors";
import type { LiveLevels } from "../../keating/live-character";
import { KEATING_BOT_BLOCKOUT_MANIFEST, KEATING_BOT_RIG_MANIFEST, KEATING_BOT_TRIAL_MANIFEST } from "./LiveCharacter";
import LiveConversation from "./LiveConversation";
import LiveRoom from "./LiveRoom";
import type { LiveSessionController } from "./use-live-session";

/** The call fills whatever it is given; in the app that is the whole window. */
const frameClass = css({ width: "100vw", height: "100vh", minHeight: "24rem" });

/** Nothing is playing in a preview, so these stand in for a voice: syllables that come and go in phrases. */
function talking(): LiveLevels {
	const seconds = performance.now() / 1000;
	const phrase = Math.max(0, Math.sin(seconds * 1.1) * 0.5 + 0.6);
	return { input: 0, output: Math.min(1, Math.abs(Math.sin(seconds * 9.3)) * phrase) };
}
function heard(): LiveLevels {
	const seconds = performance.now() / 1000;
	return { input: Math.min(1, Math.abs(Math.sin(seconds * 7.1)) * Math.max(0, Math.sin(seconds * 0.9) * 0.5 + 0.5)), output: 0 };
}

const failure: LiveFailure = {
	kind: "network",
	title: "The connection dropped",
	message: "Keating could not reach the live model. Your transcript so far is kept.",
	retry: true,
	switchModel: false,
	settings: null,
	dictation: true,
	videoOnly: false,
};

const transcript: LiveTranscriptState = {
	turns: [{
		user: "Can we make the eigenvector idea visible?",
		assistant: "Picture a transformation stretching one line while its direction stays fixed.",
	}],
	draft: { user: "", assistant: "" },
};

/** Cards exactly as the board tool would make them from a tutor's arguments. */
function boardCards(...authored: Record<string, unknown>[]): LiveBoardCard[] {
	return authored.map((args, index) => {
		const read = readLiveBoardCard(args, { id: `board-story-${index + 1}`, turn: 0, interactive: true, now: new Date("2026-12-10T12:00:00Z") });
		if ("error" in read) throw new Error(read.error);
		return read.card;
	});
}

const eigenBoard = boardCards(
	{ kind: "note", title: "Eigenvector", text: "A vector whose **direction** a transformation leaves alone. It is only stretched or shrunk: $Av = \\lambda v$." },
	{ kind: "steps", title: "Finding eigenvalues", steps: ["Write $A - \\lambda I$", "Set its determinant to zero", "Solve the polynomial for $\\lambda$"] },
	{ kind: "diagram", title: "What a matrix does to a vector", diagram: "flowchart LR\n  V[Vector] --> A[Apply the matrix]\n  A -->|direction kept| E[Eigenvector]\n  A -->|direction changed| O[Any other vector]" },
	{ kind: "flashcards", title: "Terms from this call", cards: [
		{ front: "Eigenvector", back: "A vector whose direction the transformation keeps." },
		{ front: "Eigenvalue", back: "The factor the eigenvector is scaled by." },
	] },
	{ kind: "question", title: "Quick check", question: "A matrix doubles a vector without turning it. What is the eigenvalue?",
		choices: ["0", "1", "2", "It has none"], answer: "2", why: "The vector is scaled by two and keeps its direction." },
);

function controller(
	providerId: "tavus" | "openai-realtime" | "gemini-live",
	overrides: Partial<LiveSessionController> = {},
): LiveSessionController {
	const model = liveModelsFor(providerId)[0];
	return {
		phase: "live",
		speechState: "listening",
		failure: null,
		notice: null,
		dismissNotice: fn(),
		transcript: emptyLiveTranscript(),
		tools: [],
		boardCapable: providerId !== "tavus",
		board: [],
		answerBoard: fn(async () => true),
		removeBoardCard: fn(),
		providerId,
		model,
		models: liveModelsFor(providerId),
		alternativeModel: undefined,
		tierLabel: providerId === "openai-realtime" ? "Audio duplex + image input" : "Audio + video duplex",
		videoCapable: providerId === "gemini-live",
		imageCapable: providerId === "openai-realtime",
		embeddedSurface: providerId === "tavus" ? {
			kind: "tavus",
			url: "https://tavus.daily.co/storybook-preview?t=not-a-real-token",
			title: "Keating Bot interactive video conversation",
		} : null,
		handleEmbeddedEvent: fn(),
		audioBlocked: false,
		enableAudio: fn(),
		awaitingReply: false,
		micMuted: false,
		toggleMic: fn(),
		inputStream: null,
		videoSource: null,
		videoStarting: false,
		cameraFacing: "user",
		previewRef: createRef<HTMLVideoElement>(),
		startVideo: fn(),
		stopVideo: fn(),
		flipCamera: fn(),
		sharedImage: null,
		imageSending: false,
		imageError: null,
		shareImage: fn(async () => undefined),
		framesSent: 0,
		elapsedMs: 83_000,
		retry: fn(),
		switchModel: fn(),
		end: fn(),
		...overrides,
	};
}

const meta = {
	title: "Live/LiveConversation",
	component: LiveConversation,
	parameters: { layout: "fullscreen" },
	decorators: [(Story) => <div className={frameClass}><Story /></div>],
	args: {
		session: controller("tavus", { transcript }),
		connectEmbeddedSurface: false,
		onOpenSettings: fn(),
		onUseDictation: fn(),
		onClose: fn(),
		// The stop-motion bot, so previews do not depend on a model being installed.
		character: "sprite",
	},
} satisfies Meta<typeof LiveConversation>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Safe provider-hosted preview: the Daily room is deliberately not joined. */
export const TavusKeatingBot: Story = {};

export const TavusUsingAQuizTool: Story = {
	args: {
		session: controller("tavus", {
			transcript,
			speechState: "speaking",
			tools: [{ callId: "quiz-story", name: "quiz", status: "running" }],
		}),
	},
};

export const GptRealtimeImageOnly: Story = {
	args: {
		connectEmbeddedSurface: true,
		session: controller("openai-realtime", {
			transcript,
			sharedImage: { previewUrl: "/brand/mascot-head-v2.png", filename: "quadratic-sketch.png" },
		}),
	},
};

export const GptRealtimeImageError: Story = {
	args: {
		connectEmbeddedSurface: true,
		session: controller("openai-realtime", {
			transcript,
			imageError: "Choose a JPEG or PNG image smaller than 12 MB.",
		}),
	},
};

export const GeminiNativeVideo: Story = {
	args: {
		connectEmbeddedSurface: true,
		session: controller("gemini-live", { transcript }),
	},
};

export const MobileTavus: Story = {
	parameters: { viewport: { defaultViewport: "mobile1" } },
	globals: { viewport: { value: "mobile1", isRotated: false } },
};

/** Current Not Organic GPT Live surface; example transcript, no provider call. */
export const GptLive: Story = {
	args: {
		connectEmbeddedSurface: false,
		session: controller("openai-realtime", {
			providerId: "gpt-live",
			model: liveModelsFor("gpt-live")[0],
			models: liveModelsFor("gpt-live"),
			transcript,
			tierLabel: "Audio only",
			videoCapable: false,
			imageCapable: false,
			boardCapable: false,
			sharedImage: null,
		}),
	},
};

/** The learner has finished speaking and no answer has started. */
export const GptLiveThinking: Story = {
	args: {
		connectEmbeddedSurface: false,
		session: controller("openai-realtime", {
			providerId: "gpt-live",
			model: liveModelsFor("gpt-live")[0],
			models: liveModelsFor("gpt-live"),
			transcript,
			tierLabel: "Audio only",
			videoCapable: false,
			imageCapable: false,
			awaitingReply: true,
		}),
	},
};

/** The browser refuses to play sound; the recovery control is offered and Keating is not shown speaking. */
export const GptLiveSoundBlocked: Story = {
	args: {
		connectEmbeddedSurface: false,
		session: controller("openai-realtime", {
			providerId: "gpt-live",
			model: liveModelsFor("gpt-live")[0],
			models: liveModelsFor("gpt-live"),
			transcript,
			tierLabel: "Audio only",
			videoCapable: false,
			imageCapable: false,
			speechState: "speaking",
			audioBlocked: true,
		}),
	},
};

/** Keating has the floor: the bot talks, its mouth and the glow behind it following the voice. */
export const Speaking: Story = {
	args: {
		connectEmbeddedSurface: true,
		previewLevels: talking,
		session: controller("gemini-live", { speechState: "speaking", transcript: {
			turns: transcript.turns,
			draft: { user: "", assistant: "Good. Now imagine stretching the whole plane along that line: which vectors keep pointing the same way?" },
		} }),
	},
};

/** The learner is talking: the light at the desk's edge comes up with their voice. */
export const Listening: Story = {
	args: {
		connectEmbeddedSurface: true,
		previewLevels: heard,
		session: controller("gemini-live", { transcript: { turns: transcript.turns, draft: { user: "So the direction stays the same, but the length", assistant: "" } } }),
	},
};

export const Connecting: Story = {
	args: { connectEmbeddedSurface: true, session: controller("gemini-live", { phase: "connecting", speechState: "connecting", elapsedMs: 0 }) },
};

/** A tool is running, so the bot is thinking and says what it is working on. */
export const Thinking: Story = {
	args: {
		connectEmbeddedSurface: true,
		session: controller("gemini-live", { transcript, tools: [{ callId: "story-search", name: "search_library", status: "running" }] }),
	},
};

export const NotConnected: Story = {
	args: { connectEmbeddedSurface: true, session: controller("gemini-live", { transcript, phase: "failed", speechState: "closed", failure }) },
};

/** The learner's shared screen sits in the corner and the bot looks towards it. */
export const SharingAScreen: Story = {
	args: { connectEmbeddedSurface: true, session: controller("gemini-live", { transcript, videoSource: "screen" }) },
};

/** The stand-in rig, to try the 3D stage before the real model is delivered. Needs WebGL. */
export const RiggedBlockout: Story = {
	args: {
		connectEmbeddedSurface: true,
		previewLevels: talking,
		character: { manifestUrl: KEATING_BOT_BLOCKOUT_MANIFEST },
		session: controller("gemini-live", { transcript, speechState: "speaking" }),
	},
};

export const RiggedBlockoutWithCards: Story = {
	args: {
		connectEmbeddedSurface: true,
		previewLevels: talking,
		character: { manifestUrl: KEATING_BOT_BLOCKOUT_MANIFEST },
		session: controller("gemini-live", { transcript, speechState: "speaking", board: eigenBoard }),
	},
};

/**
 * The generated trial model: the mascot through Meshy 7.5, rigged by Meshy Rigging, with the stage's
 * own face on a screen added over the baked one. Needs WebGL.
 */
export const GeneratedTrial: Story = {
	args: {
		connectEmbeddedSurface: true,
		previewLevels: talking,
		character: { manifestUrl: KEATING_BOT_TRIAL_MANIFEST },
		session: controller("gemini-live", { transcript, speechState: "speaking" }),
	},
};

export const GeneratedTrialWithCards: Story = {
	args: {
		connectEmbeddedSurface: true,
		previewLevels: talking,
		character: { manifestUrl: KEATING_BOT_TRIAL_MANIFEST },
		session: controller("gemini-live", { transcript, speechState: "speaking", board: eigenBoard }),
	},
};

export const GeneratedTrialListening: Story = {
	args: {
		connectEmbeddedSurface: true,
		previewLevels: heard,
		character: { manifestUrl: KEATING_BOT_TRIAL_MANIFEST },
		session: controller("gemini-live", { transcript, speechState: "listening" }),
	},
};

/**
 * Whatever is installed at `public/models/keating-bot/manifest.json`. While that file is the
 * placeholder, or names a model the stage cannot use, this shows the stop-motion bot: the same
 * fallback a learner gets.
 */
export const InstalledModel: Story = {
	args: {
		connectEmbeddedSurface: true,
		previewLevels: talking,
		character: { manifestUrl: KEATING_BOT_RIG_MANIFEST },
		session: controller("gemini-live", { transcript, speechState: "speaking" }),
	},
};

export const InstalledModelWithCards: Story = {
	args: {
		connectEmbeddedSurface: true,
		previewLevels: talking,
		character: { manifestUrl: KEATING_BOT_RIG_MANIFEST },
		session: controller("gemini-live", { transcript, speechState: "speaking", board: eigenBoard }),
	},
};

/** The newest card has the board; earlier ones are a step back. */
export const BoardWithCards: Story = {
	args: {
		connectEmbeddedSurface: true,
		previewLevels: talking,
		session: controller("gemini-live", { transcript, speechState: "speaking", board: eigenBoard }),
	},
	play: async ({ canvasElement, args }) => {
		const canvas = within(canvasElement);
		const board = within(canvas.getByRole("region", { name: "Board" }));
		await expect(board.getByLabelText("Card 5 of 5")).toBeTruthy();
		await expect(board.getByText(/doubles a vector without turning it/)).toBeTruthy();
		// Answering by tapping tells the tutor which choice it was.
		await userEvent.click(board.getByRole("radio", { name: "2" }));
		await userEvent.click(board.getByRole("button", { name: "Send answer" }));
		await expect(args.session.answerBoard).toHaveBeenCalledWith("board-story-5", ["choice-3"]);
		// Earlier cards are one step back and keep their place.
		await userEvent.click(board.getByRole("button", { name: "Earlier card" }));
		await expect(board.getByLabelText("Card 4 of 5")).toBeTruthy();
		await expect(board.getByText("Terms from this call")).toBeTruthy();
		// Flashcards flip here; scheduling them for review is left to the deck saved in the conversation.
		await userEvent.click(board.getByRole("button", { name: "Show answer" }));
		await expect(board.getByText("A vector whose direction the transformation keeps.")).toBeTruthy();
		await expect(board.queryByText("Again")).toBeNull();
	},
};

const composerClass = css({
	position: "absolute", left: "50%", bottom: "1.2rem", transform: "translateX(-50%)", width: "min(100% - 2rem, 30rem)",
	display: "flex", alignItems: "center", gap: "0.5rem", padding: "0.4rem 0.5rem 0.4rem 0.9rem",
	border: "1px solid var(--line)", borderRadius: "0.5rem", background: "var(--card)", color: "var(--ink-soft)", fontSize: "0.7rem",
});

/** The chat's composer, reduced to the one button that matters here, with the room it opens. */
function RoomFromTheButton(args: ComponentProps<typeof LiveConversation>) {
	const [open, setOpen] = useState(false);
	const [ended, setEnded] = useState(false);
	const origin = useRef<{ x: number; y: number } | null>(null);
	const end = () => setEnded(true);
	return (
		<div className={css({ position: "relative", width: "100%", height: "100%", background: "var(--paper)" })}>
			<div className={composerClass}>
				<span className={css({ marginRight: "auto" })}>Ask Keating anything</span>
				<IconButton
					label="Start a live conversation"
					glyph="wave"
					onClick={(event) => {
						const box = event.currentTarget.getBoundingClientRect();
						origin.current = { x: box.left + box.width / 2, y: box.top + box.height / 2 };
						setEnded(false);
						setOpen(true);
					}}
				/>
			</div>
			{open && (
				<LiveRoom origin={origin.current} ended={ended} onClosed={() => setOpen(false)}>
					<LiveConversation {...args} session={{ ...args.session, phase: ended ? "ended" : "live", end }} onClose={end} />
				</LiveRoom>
			)}
		</div>
	);
}

/**
 * The way in and the way out. Pressing the button opens the room out of that
 * button; ending the call lets the bot wave, then the room closes back into it.
 */
export const OpeningFromTheButton: Story = {
	args: {
		connectEmbeddedSurface: true,
		previewLevels: talking,
		session: controller("gemini-live", { transcript, speechState: "speaking" }),
	},
	render: (args) => <RoomFromTheButton {...args} />,
	play: async ({ canvasElement }) => {
		const page = within(canvasElement.ownerDocument.body);
		await userEvent.click(page.getByRole("button", { name: "Start a live conversation" }));
		const room = await page.findByRole("dialog", { name: "Live voice conversation" });
		await expect(within(room).getByRole("status")).toBeTruthy();
		await userEvent.click(within(room).getByRole("button", { name: "End" }));
		// The bot says goodbye before the room goes.
		await expect(within(room).getByRole("status")).toHaveTextContent(/ended/iu);
		await waitFor(() => expect(page.queryByRole("dialog", { name: "Live voice conversation" })).toBeNull(), { timeout: 3000 });
		await expect(page.getByRole("button", { name: "Start a live conversation" })).toBeTruthy();
	},
};

export const BoardOnAPhone: Story = {
	args: {
		connectEmbeddedSurface: true,
		session: controller("gemini-live", { transcript, speechState: "speaking", board: eigenBoard.slice(0, 1) }),
	},
	parameters: { viewport: { defaultViewport: "mobile1" } },
	globals: { viewport: { value: "mobile1", isRotated: false } },
};
