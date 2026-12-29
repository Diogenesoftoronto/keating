import { KeatingGlyph } from "../../design-system/glyphs";
import { useKeatingAgentStore } from "../../stores/keating-agent-store";

/** Says so for as long as the chat on screen is not being kept. */
export function ChatSaveTrouble() {
	const failed = useKeatingAgentStore((state) => state.chatSaveFailed);
	return failed && <p role="alert" className="ch-save-trouble"><KeatingGlyph name="alert" size={14} />
		<span><b>This chat is not being saved.</b> There may be no room left on this device. Keep the page open, or copy what you want to keep. Keating tries again with every message.</span></p>;
}
