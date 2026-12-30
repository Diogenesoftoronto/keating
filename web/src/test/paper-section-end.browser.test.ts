import { expect, test } from "bun:test";
import { openBrowserPage } from "./fixtures/browser-page";

test("a game over the paper reads none of it", async () => {
	const { page, errors, close } = await openBrowserPage("paper-section-end", `
		import { useState } from "react";
		import { createRoot } from "react-dom/client";
		import { PaperDeskProvider } from "../components/papers/desk";
		import { SectionEnd, useAway } from "../components/papers/SectionEnd";
		import { emptyProgress } from "../keating/papers/progress";

		// Three hundred words, which nobody follows in less than twenty seconds.
		const block = (kind, text) => ({ kind, text, box: [0, 0, 1, 1] });
		const paper = { key: "paper", sections: [{ id: "1-method", title: "Method", page: 1, block: 0 }],
			pages: [{ number: 1, width: 600, height: 800, blocks: [block("heading", "Method"), block("paragraph", "word ".repeat(300).trim())] }] };
		const pace = { since: 0 };
		function Paper() {
			const [progress, setProgress] = useState(emptyProgress("paper", [], "A paper", 0)), [playing, setPlaying] = useState(false);
			useAway(playing, pace);
			return <>
				<button type="button" onClick={() => setPlaying(!playing)}>{playing ? "Leave the arcade" : "Open the arcade"}</button>
				<output>{Object.keys(progress.read).length} read</output>
				<div inert={playing}><PaperDeskProvider value={{ paper, progress, questions: [], tutor: false, pace, change: next => setProgress(next) }}><SectionEnd index={0} /></PaperDeskProvider></div>
			</>;
		}
		window.open = () => { pace.since = performance.now(); createRoot(document.querySelector("main")).render(<Paper />); };
	`);
	try {
		await page.clock.install();
		await page.evaluate(() => { window.open(); });
		await page.getByRole("group", { name: "After Method" }).waitFor();
		const seconds = async (count: number) => { await page.clock.runFor(count * 1000); return page.locator("output").textContent(); };

		await page.getByRole("button", { name: "Open the arcade" }).click();
		expect(await seconds(120)).toBe("0 read");
		await page.getByRole("button", { name: "Leave the arcade" }).click();
		expect(await seconds(12)).toBe("0 read");
		expect(await seconds(15)).toBe("1 read");
		expect(errors).toEqual([]);
	} finally {
		await close();
	}
}, 60_000);
