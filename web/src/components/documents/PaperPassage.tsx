import { useId, useState } from "react";

export function passageShortcut(event: Pick<KeyboardEvent, "key" | "ctrlKey" | "altKey" | "metaKey" | "repeat">, focused: boolean) {
	if (!focused || event.ctrlKey || event.altKey || event.metaKey || event.repeat) return;
	if (/^[123]$/.test(event.key)) return Number(event.key);
}

function Citation({ text, entry, jump }: { text: string; entry: string; jump: () => void }) {
	const id = useId();
	const [open, setOpen] = useState(false);
	return <span className="rd-reference" onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}>
		<a href="#section-7" aria-describedby={open ? id : undefined}
			onFocus={() => setOpen(true)} onBlur={() => setOpen(false)}
			onKeyDown={event => { if (event.key === "Escape") setOpen(false); }}
			onClick={event => { event.preventDefault(); setOpen(false); jump(); }}>{text}</a>
		{open && <span role="tooltip" id={id} data-quote-exclude="">{entry} · Bibliography, p. 15</span>}
	</span>;
}

export function PaperPassage({ text, bibliography, jump }: { text: string; bibliography: string; jump: () => void }) {
	return text.split(/(\([A-Z][^()\n]{1,45}, (?:19|20)\d{2}\))/g).map((part, index) => {
		if (index % 2 === 0) return part;
		const surname = part.slice(1).split(/[ ,]/)[0];
		const year = part.slice(-5, -1);
		const entry = bibliography.split("\n\n").find(line => line.startsWith(surname + ",") && line.includes("(" + year + ")"));
		return entry ? <Citation key={index} text={part} entry={entry} jump={jump} /> : part;
	});
}
