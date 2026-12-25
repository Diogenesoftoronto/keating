import { useRef } from "react";
import { Button, Segmented, Switch } from "../../../design-system/kit";
import { useKeatingUiSettings } from "../../../hooks/use-ui-settings";
import type { CueId } from "../../../keating/sound/catalogue";
import { previewCue } from "../../../keating/sound/install";
import {
	SOUND_CATEGORIES,
	type SoundCategory,
	type SoundSettings as SoundChoices,
} from "../../../keating/sound/settings";
import { SavedHint } from "../ui";
import { Row } from "./InterfaceSections";

/** What a category sounds like, for its Preview button and for the slider when it is let go. */
const EXAMPLES: Record<SoundCategory, { cue: CueId; name: string }> = {
	interface: { cue: "chat.send", name: "interface sounds" },
	learning: { cue: "quiz.correct", name: "answers and progress" },
	companion: { cue: "companion.happy", name: "companion sounds" },
	games: { cue: "arcade.start", name: "game sounds" },
	music: { cue: "arcade.win", name: "music" },
};

/** A volume from 0 to 100. Letting go of the slider plays the example, so the change can be heard. */
function Volume({
	id,
	value,
	example,
	onChange,
}: {
	id: string;
	value: number;
	example: CueId;
	onChange(value: number): void;
}) {
	const moved = useRef(false);
	const settle = () => {
		if (moved.current) previewCue(example);
		moved.current = false;
	};
	return (
		<span className="st-volume">
			<input
				type="range"
				min={0}
				max={100}
				step={5}
				value={value}
				aria-labelledby={id + "-label"}
				aria-valuetext={value + "%"}
				onChange={(event) => {
					moved.current = true;
					onChange(event.currentTarget.valueAsNumber);
				}}
				onPointerUp={settle}
				onKeyUp={settle}
			/>
			<output>{value}%</output>
		</span>
	);
}

export function SoundSettings() {
	const [{ sound }, update] = useKeatingUiSettings();
	const change = (choice: Partial<SoundChoices>) =>
		update({ sound: { ...sound, ...choice } });
	return (
		<>
			<Row
				id="sound"
				why={sound.muted && "Turn sound on to choose what plays and how loud."}
			>
				<Switch
					labelledBy="sound-label"
					checked={!sound.muted}
					onChange={(on) => {
						change({ muted: !on });
						if (on) previewCue("chat.reply.complete");
					}}
				/>
			</Row>
			<fieldset
				className="st-rows"
				disabled={sound.muted}
				aria-label="What plays and how loud"
			>
				<Row id="sound-essential">
					<Segmented
						label="What plays"
						value={sound.essentialOnly ? "essential" : "everything"}
						onChange={(value) =>
							change({ essentialOnly: value === "essential" })
						}
						options={[
							{ value: "everything", label: "Everything" },
							{ value: "essential", label: "Essential only" },
						]}
					/>
				</Row>
				<Row id="sound-volume">
					<Volume
						id="sound-volume"
						value={sound.volume}
						example={EXAMPLES.learning.cue}
						onChange={(volume) => change({ volume })}
					/>
				</Row>
				{SOUND_CATEGORIES.map((category) => {
					const { cue, name } = EXAMPLES[category];
					return (
						<Row key={category} id={"sound-" + category}>
							<Volume
								id={"sound-" + category}
								value={sound.levels[category]}
								example={cue}
								onChange={(level) =>
									change({ levels: { ...sound.levels, [category]: level } })
								}
							/>
							<Button
								size="sm"
								glyph="speaker"
								aria-label={"Preview " + name}
								onClick={() => previewCue(cue)}
							>
								Preview
							</Button>
						</Row>
					);
				})}
			</fieldset>
			<SavedHint />
		</>
	);
}
