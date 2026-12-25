import { useEffect, useLayoutEffect, useId, useMemo, useRef, useState } from "react";
import { AssistantChatPanel } from "../components/AssistantChatPanel";
import { hasNotOrganicProductSession, promptNotOrganicAccess } from "../components/NotOrganicAccessPromptDialog";
import { captureSelectionQuote, highlightPassage, sourceText } from "../components/chat/quote-dom";
import { SessionRail } from "../components/SessionRail";
import { documentId, loadDocument, saveDocument } from "../keating/documents/document-store";
import { DocumentReader, DocumentViewSwitch } from "../components/documents/DocumentReader";
import { placeAgainstAnchor } from "../components/trajectory/anchor-position";
import { KeatingGlyph } from "../design-system/glyphs";
import { useKeatingAgent } from "../hooks/useKeatingAgent";
import { openPdfPages, type TextPdfPages } from "../keating/documents/pdf-pages";
import type { ReadPage } from "../keating/documents/types";
import { marks, pageId, questionIn, findPassages, paperId, quoteAttributes, sections, transition, type Mark } from "../keating/paper-reader";
import { REVEAL_QUOTE_SOURCE_EVENT, resolveQuote, parseQuotedTurn, serializeQuotedTurn, passageQuoteDisplayText, type PassageQuote, type RevealQuoteSourceDetail } from "../keating/passage-quote";
import { addDraftQuote } from "../keating/passage-quote-draft";
import { playCue } from "../keating/sound/cue";
import type { StarterPrompt } from "../keating/starter-prompts";
import "./chat/chat-surface.css";
import "./paper-reader.css";

import { KeatingApiKeyPromptDialog, promptKeatingApiKey } from "../components/KeatingApiKeyPromptDialog";
import { getAppStorage } from "../keating/app-storage";
import type { ReaderPanel } from "../components/documents/ReaderReply";
import { PaperPassage, passageShortcut } from "../components/documents/PaperPassage";

const pdfUrl = "/keating-metaharness.pdf";
const starters: StarterPrompt[] = [
	{ label: "Start here", text: "What do I need to know first?", detail: "three questions, then we begin", domain: "paper" },
	{ label: "Predict", text: "Guess the main claim from the title", detail: "Keating holds it until Results", domain: "paper" },
	{ label: "Plan", text: "Give me a route through 15 pages", detail: "what to read closely, what to skim", domain: "paper" },
	{ label: "Rebuild", text: "Hide the results table until I've guessed it", detail: "you sketch it, then compare", domain: "paper" },
];
type Book = { pdf: TextPdfPages; pages: ReadPage[] };
type SelectionInfo = { quote: PassageQuote; truncated: boolean; rect: DOMRect; section: number; origin?: HTMLElement };
type Intent = "learn" | "use";
type Position = { section: number; page: number; paragraph: string };
type Saved = { quote: PassageQuote; section: number; kind: "lost" | "highlight" | "explained"; answer?: string };
type Request = { text: string; check?: number; draft?: PassageQuote };
type Turn = Parameters<NonNullable<ReaderPanel["footer"]>>[0];

function read<T>(key: string, fallback: T): T {
	try { return JSON.parse(localStorage.getItem(paperId + ":" + key) ?? "null") ?? fallback; }
	catch { return fallback; }
}
function save(key: string, value: unknown) {
	try { localStorage.setItem(paperId + ":" + key, JSON.stringify(value)); } catch { /* private browsing */ }
}
function useSaved<T>(key: string, initial: T) {
	const [value, set] = useState<T>(() => read(key, initial));
	useEffect(() => save(key, value), [value, key]);
	return [value, set] as const;
}

function IntentPicker({ intent, change }: { intent: Intent; change: (value: Intent) => void }) {
	const group = useId();
	return <fieldset className="rd-intent" role="radiogroup" aria-label="Reading intent">
		<legend>I'm reading this to</legend>
		{(["learn", "use"] as const).map(value => <label key={value}>
			<input type="radio" name={group} checked={intent === value} onChange={() => change(value)} />
			{value === "learn" ? "Learn it" : "Use it"}
			<small>{value === "learn" ? "Keating asks first" : "Keating answers first, with pages"}</small>
		</label>)}
	</fieldset>;
}

type ChatProps = {
	pages: ReadPage[]; jump: (page: number) => void; request: Request | null; consumed: () => void;
	keyProvider?: string; intent: Intent; change: (intent: Intent) => void; keepReading: () => void;
	setProvider: (name: string) => void; onTold: (index: number) => void; questionSection: number; section: number; checked: (index: number) => void;
	onQuestion: (text: string, section: number) => void;
};

function ReaderActions({ turn, props, switchModel, session }: {
	turn: Turn; props: ChatProps; switchModel: () => void; session?: string;
}) {
	const sent = useRef<Request | null>(null);
	const [full, setFull] = useState(false);
	const [checking, setChecking] = useState<Request>();
	const question = questionIn(turn.reply);
	const [telling, setTelling] = useState<number>();
	const asking = useRef<number | undefined>(undefined);
	useEffect(() => {
		const request = props.request;
		if (!session || !request || turn.busy || sent.current === request) return;
		sent.current = request;
		props.consumed();
		if (request.draft) {
			setFull(addDraftQuote(session, request.draft) === "full");
		} else {
			setChecking(request.check === undefined ? undefined : request);
			void turn.send(request.text);
		}
	}, [props, session, turn]);
	useEffect(() => {
		if (!session) return;
		if (turn.busy) {
			asking.current ??= props.section;
			return;
		}
		if (turn.failed || !turn.reply) return;
		const source = parseQuotedTurn(turn.draft)?.quotes[0]?.source;
		const quotedSection = source?.kind === "document" ? sections.findIndex(s => source.label?.endsWith(" · " + s.name)) : -1;
		const followUp = turn.draft === "Give me a hint" || turn.draft === "Just tell me";
		props.onQuestion(question, quotedSection >= 0 ? quotedSection
			: checking?.check ?? (followUp ? props.questionSection : asking.current ?? props.section));
		asking.current = undefined;
		if (telling !== undefined && turn.draft === "Just tell me") {
			props.onTold(telling);
			setTelling(undefined);
		}
		if (checking?.check !== undefined && turn.draft === checking.text && turn.reply && !turn.failed) {
			props.checked(checking.check);
			setChecking(undefined);
		}
	}, [session, question, turn.busy, turn.failed, turn.reply, turn.draft, checking, telling, props]);
	if (turn.busy) return null;
	if (turn.failed) return <section className="rd-recovery" role="alert">
		<strong>Keating couldn't reply. Your draft is still here.</strong>
		<p>{passageQuoteDisplayText(turn.draft)}</p>
		<button onClick={() => turn.retry ? turn.retry() : turn.send(turn.draft)}>Retry</button>
		<button onClick={switchModel}>Switch model</button><button onClick={props.keepReading}>Keep reading</button>
	</section>;
	return <>
		{full && <p role="alert">Remove a quote before adding another.</p>}
		{question && <div className="rd-chips">
			<button onClick={() => void turn.send("Give me a hint")}>Give me a hint</button>
			<button onClick={() => { setTelling(props.questionSection); void turn.send("Just tell me"); }}>Just tell me</button>
		</div>}
	</>;
}

function PaperChat(props: ChatProps) {
	const paper = useMemo(() => ({ id: paperId, pages: props.pages.map(page => page.markdown), intent: props.intent, keyProvider: props.keyProvider }),
		[props.pages, props.intent, props.keyProvider]);
	const agent = useKeatingAgent({ document: paper });
	const provider = agent.activeModel?.provider;
	useEffect(() => {
		if (provider) props.setProvider(provider === "notorganic" ? "Not Organic" : provider);
	}, [provider, props.setProvider]);
	return <>
		<AssistantChatPanel ref={agent.chatPanelRef} reader={{
			pageCount: props.pages.length, onPage: props.jump,
			controls: <IntentPicker intent={props.intent} change={props.change} />,
			footer: turn => <ReaderActions turn={turn} props={props} switchModel={agent.openModelSelector} session={turn.session} />,
		}} className="chat-page-panel" initialPrompts={starters} teachingAdjustment={agent.teachingAdjustment}
			emptyStateTitle="What do you want to understand here?"
			emptyStateDescription="Ask in your own words, quote a passage, or pick a starting point." />
		<div className="rd-mode">keating asks before it tells — 'just tell me' always works</div>
		{agent.dialogs}
	</>;
}

function loadMarks(): Mark[] {
	const saved = read<string[]>("sections", []);
	return sections.map((_, i) => Object.hasOwn(marks, saved[i]) ? saved[i] as Mark : "unstarted");
}

function Moves({ selection, host, locked, pick, dismiss }: {
	selection: SelectionInfo; host: HTMLElement; locked: boolean; pick: (n: number) => void; dismiss: () => void;
}) {
	const bar = useRef<HTMLDivElement>(null);
	const [more, setMore] = useState(false);
	useLayoutEffect(() => {
		const node = bar.current!;
		function position() {
			const box = host.getBoundingClientRect();
			node.style.maxWidth = Math.max(1, box.width - 16) + "px";
			const anchor = selection.rect;
			const point = placeAgainstAnchor({ left: anchor.left - box.left, top: anchor.top - box.top, width: anchor.width, height: anchor.height },
				node.getBoundingClientRect(), box, { preferred: "above" });
			node.style.left = box.left + point.left + "px";
			node.style.top = box.top + point.top + "px";
		}
		position();
		if (selection.origin) node.focus({ preventScroll: true });
		const observer = new ResizeObserver(position);
		observer.observe(host); observer.observe(node);
		return () => observer.disconnect();
	}, [selection, host]);
	return <div ref={bar} className="rd-selection" role="toolbar" aria-label="Passage moves" tabIndex={0}
		onMouseDown={e => e.preventDefault()} onKeyDown={e => {
			if (e.key === "Escape") { dismiss(); selection.origin?.focus({ preventScroll: true }); }
			const shortcut = passageShortcut(e, e.currentTarget.contains(document.activeElement));
			if (shortcut) { e.preventDefault(); pick(shortcut); }
		}}>
		{["I'm lost", "Say it in my words", "Ask"].map((label, i) => <button key={label} onClick={() => pick(i + 1)}>
			{label} {locked ? <small>Sign in to use</small> : <kbd>{i + 1}</kbd>}</button>)}
		<button aria-label="More passage moves" aria-expanded={more} onClick={() => setMore(!more)}>⋯</button>
		{more && <button onClick={() => pick(4)}>Highlight {locked && "· Sign in to use"}</button>}
	</div>;
}

export function PaperReader() {
	const [book, setBook] = useState<Book>();
	const [failed, setFailed] = useState(false);
	const [access, setAccess] = useState("");
	const [provider, setProvider] = useState("");
	const [keys, setKeys] = useState(false);
	const [original, setOriginal] = useState(false);
	const [panel, setPanel] = useState(() => window.matchMedia("(min-width:1100px)").matches);
	const [tab, setTab] = useState("Chat");
	const [intent, setIntent] = useSaved<Intent>("intent", "learn");
	const [zoom, setZoom] = useState(1);
	const [page, setPage] = useState(1);
	const [section, setSection] = useState(0);
	const [states, setStates] = useState(loadMarks);
	const [selection, setSelection] = useState<SelectionInfo | null>(null);
	const [attempt, setAttempt] = useState<SelectionInfo | null>(null);
	const [answer, setAnswer] = useState("");
	const [notes, setNotes] = useSaved("notes", "");
	const [saved, setSaved] = useSaved<Saved[]>("passages", []);
	const [pending, setPending] = useState<Request | null>(null);
	const [question, setQuestion] = useSaved("question", "");
	const [questionSection, setQuestionSection] = useSaved("question-section", 0);
	const [resume, setResume] = useState(() => read<Position | null>("position", null));
	const [checks, setChecks] = useSaved<"new" | "offered" | "on" | "off">("checks", "new");
	const [skips, setSkips] = useSaved("skips", 0);
	const [check, setCheck] = useState<number>();
	const [response, setResponse] = useState("");
	const [find, setFind] = useState(false);
	const [query, setQuery] = useState("");
	const [hit, setHit] = useState(0);
	const results = useMemo(() => findPassages(book?.pages.map(p => p.markdown) ?? [], query), [book, query]);
	const scroll = useRef<HTMLElement>(null);
	const target = useRef<string | null>(null);
	const resumed = useRef(false);
	const toggle = useRef<HTMLButtonElement>(null);
	const close = useRef<HTMLButtonElement>(null);
	const previous = useRef(0);
	const navigating = useRef(false);
	const signedIn = !!access;
	const tabs = saved.some(item => item.kind === "explained") ? ["Chat", "Notes", "In your words"] : ["Chat", "Notes"];
	useEffect(() => {
		void (async () => {
			if (await hasNotOrganicProductSession()) return setAccess("account");
			const keys = getAppStorage().providerKeys;
			for (const provider of ["openai", "google", "inception"]) {
				if (await keys.get(provider)) return setAccess(provider);
			}
		})().catch(() => {});
	}, []);
	useEffect(() => {
		let stale = false;
		let pdf: TextPdfPages | undefined;
		const controller = new AbortController();

		void (async () => {
			const response = await fetch(pdfUrl, { signal: controller.signal });
			if (!response.ok) throw Error("PDF unavailable");
			const bytes = new Uint8Array(await response.arrayBuffer());
			pdf = await openPdfPages(bytes);
			if (stale) return pdf.close();
			const id = await documentId(bytes).catch(() => undefined);
			const cached = id ? await loadDocument(id).catch(() => undefined) : undefined;
			// Respect a previous local import. Older attachment Markdown may not have paragraph anchors.
			const pages = cached?.pages.length === pdf.pageCount && sections.slice(1).every(section =>
				cached.pages[section.page - 1].markdown.split("\n\n").includes(section.name))
				? cached.pages
				: await Promise.all(Array.from({ length: pdf.pageCount }, (_, i) => pdf!.read(i + 1)));
			if (!stale && id && !cached) {
				const file = new Blob([bytes], { type: "application/pdf" });
				void saveDocument({ id, name: pdfUrl.slice(1), type: file.type, size: file.size, addedAt: new Date().toISOString(), pages }, file)
					.catch(() => { /* The bundled paper also works without browser storage. */ });
			}
			if (!stale) setBook({ pdf, pages });
		})().catch(() => { if (!stale) setFailed(true); });
		return () => { stale = true; controller.abort(); pdf?.close(); };
	}, []);
	function mark(index: number, action: Mark) {
		if (!signedIn) return;
		setStates(old => old.map((state, i) => i === index ? transition(state, action, i) : state));
	}
	useEffect(() => { if (signedIn) save("sections", states); }, [states, signedIn]);
	useLayoutEffect(() => {
		if (!book || resumed.current) return;
		resumed.current = true;
		if (!resume) return;
		previous.current = resume.section;
		document.getElementById(resume.paragraph)?.scrollIntoView();
	}, [book, resume]);
	function jump(id: string) {
		navigating.current = true;
		document.getElementById(id)?.scrollIntoView({ block: "start", behavior: "instant" });
		requestAnimationFrame(() => { navigating.current = false; });
		if (window.matchMedia("(max-width:1099px)").matches) setPanel(false);
	}
	useLayoutEffect(() => {
		if (target.current) jump(target.current);
		target.current = null;
	}, [original]);
	useEffect(() => {
		let observer: MutationObserver | undefined;
		let timeout: number | undefined;
		function stopWaiting() {
			observer?.disconnect();
			window.clearTimeout(timeout);
		}
		function reveal(event: Event) {
			const detail = (event as CustomEvent<RevealQuoteSourceDetail>).detail;
			if (detail.kind !== "document" || !detail.id.startsWith("keating-paper:p")) return;
			const node = document.getElementById(detail.id);
			if (!node) return;
			stopWaiting();
			if (window.matchMedia("(max-width:1099px)").matches) setPanel(false);
			jump(detail.id);
			function show(element: HTMLElement) {
				const result = resolveQuote({ ...detail, source: detail }, sourceText(element));
				if (result.status !== "found") return false;
				stopWaiting();
				return highlightPassage(element, result.start, result.end);
			}
			if (!show(node)) {
				observer = new MutationObserver(() => show(node));
				observer.observe(node, { childList: true, subtree: true });
				timeout = window.setTimeout(stopWaiting, 5000);
			}
		}
		window.addEventListener(REVEAL_QUOTE_SOURCE_EVENT, reveal);
		return () => { stopWaiting(); window.removeEventListener(REVEAL_QUOTE_SOURCE_EVENT, reveal); };
	}, []);
	useEffect(() => {
		function capture() {
			if (document.activeElement?.closest(".rd-selection")) return;
			const range = window.getSelection();
			const picked = captureSelectionQuote(range);
			if (!picked || !scroll.current?.contains(picked.source)) return setSelection(null);
			const rect = range!.getRangeAt(0).getBoundingClientRect();
			const index = Array.from(scroll.current.querySelectorAll("[data-section]")).filter(el => el.getBoundingClientRect().top <= rect.top + 4).length - 1;
			const current = Math.max(0, index);
			const source = picked.quote.source;
			source.label = (source.label?.split(" · ")[0] + " · " + sections[current].name).slice(0, 80);
			setSelection(existing => existing?.origin && existing.quote.exact === picked.quote.exact
				? existing : { ...picked, rect, section: current });
		}
		document.addEventListener("selectionchange", capture);
		return () => document.removeEventListener("selectionchange", capture);
	}, []);
	function openTab(name: string) {
		setResume(null); setCheck(undefined); setPanel(true); setTab(name);
		if (!panel || scroll.current?.contains(document.activeElement)) requestAnimationFrame(() => close.current?.focus());
	}
	function pick(action: number) {
		if (!selection) return;
		setSelection(null);
		window.getSelection()?.removeAllRanges();
		if (!signedIn) return openTab("Chat");
		const { quote, section } = selection;
		if (action === 2) {
			setAttempt(selection); setAnswer(""); openTab("Notes"); return;
		}
		if (action === 4) {
			playCue("reader.passage.save");
			setSaved(old => [...old, { quote, section, kind: "highlight" }]); openTab("Notes"); return;
		}
		if (action === 1) {
			mark(section, "lost");
			playCue("reader.passage.save");
			setSaved(old => [...old, { quote, section, kind: "lost" }]);
			setPending({ text: serializeQuotedTurn({ quotes: [quote], question: "I'm lost here" }) });
		} else setPending({ text: "", draft: quote });
		openTab("Chat");
	}
	function track() {
		const host = scroll.current!;
		const y = host.getBoundingClientRect().top + host.clientHeight * .18;
		let nextPage = 1, nextSection = 0, paragraph = "";
		for (const node of host.querySelectorAll<HTMLElement>("[data-page],[data-section],[data-paragraph]")) {
			if (node.getBoundingClientRect().top > y) break;
			if (node.dataset.page) { nextPage = Number(node.dataset.page); paragraph = ""; }
			if (node.dataset.section) nextSection = Number(node.dataset.section);
			if (node.dataset.paragraph) paragraph = node.id;
		}
		if (previous.current !== nextSection) {
			const ended = previous.current;
			previous.current = nextSection;
			if (!navigating.current && signedIn && !resume && ended > 0 && nextSection === ended + 1 && states[ended] !== "skipped" && states[ended] !== "checked"
				&& (checks === "on" || (checks === "new" && ended === 1))) {
				if (checks === "new") setChecks("offered");
				setResponse(""); setCheck(ended); setPanel(false);
			} else setCheck(undefined);
		}
		setPage(nextPage); setSection(nextSection);
		save("position", { page: nextPage, section: nextSection, paragraph: paragraph || pageId(nextPage) });
		setSelection(null);
	}
	function findHit(index: number) {
		if (!results.length) return;
		const next = (index + results.length) % results.length;
		setHit(next);
		const result = results[next];
		jump(pageId(result.page) + (original ? "" : "-" + result.paragraph));
	}
	useEffect(() => {
		if (find && results.length) findHit(0);
	}, [results, find, original]);
	useEffect(() => {
		function key(e: KeyboardEvent) {
			if (e.key === "Escape") { setSelection(null); setFind(false); }
			if (e.key === "f" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); setFind(true); }
		}
		window.addEventListener("keydown", key);
		return () => window.removeEventListener("keydown", key);
	}, []);
	function keyboardMoves(node: HTMLElement) {
		const range = document.createRange();
		range.selectNodeContents(node);
		const selection = window.getSelection();
		selection?.removeAllRanges(); selection?.addRange(range);
		const picked = captureSelectionQuote(selection);
		if (!picked) return;
		const current = Number(node.dataset.index);
		picked.quote.source.label = quoteAttributes(Number(node.closest("article")?.dataset.page), sections[current].name)["data-quote-source-label"];
		setSelection({ ...picked, rect: node.getBoundingClientRect(), section: current, origin: node });
	}
	function goQuote(quote: PassageQuote) {
		window.dispatchEvent(new CustomEvent(REVEAL_QUOTE_SOURCE_EVENT, { detail: { ...quote.source, exact: quote.exact, prefix: quote.prefix, suffix: quote.suffix } }));
	}
	const hitText = find && results[hit];
	return <div className="rd">
		<header className="rd-top">
			<a href="/paper" aria-label="Back to paper"><KeatingGlyph name="doc" size={18} /></a>
			<DocumentViewSwitch paper side={original ? "page" : "text"} onChange={side => {
				if (original === (side === "page")) return;
				target.current = sections[section].page === page ? "section-" + section : pageId(page);
				setOriginal(side === "page"); setZoom(1);
			}} />
			<span>p. {page} of 15 · {sections[section].name}</span>
			<button aria-expanded={find} onClick={() => setFind(!find)}>Find</button>
			<details><summary aria-label="Paper actions">•••</summary><div>
				<span>{original ? "Zoom" : "Text size"} {Math.round(zoom * 100)}%</span>
				<button aria-label="Decrease size" disabled={zoom <= .7} onClick={() => setZoom(z => z - .1)}>−</button>
				<button aria-label="Increase size" disabled={zoom >= 2} onClick={() => setZoom(z => z + .1)}>+</button>
				<a href={pdfUrl} download>Download</a><button onClick={() => original ? window.open(pdfUrl, "_blank", "noopener") : window.print()}>{original ? "Open PDF to print" : "Print"}</button>
				{signedIn && <>
					<IntentPicker intent={intent} change={setIntent} />
					<button onClick={() => { setChecks(checks === "on" ? "off" : "on"); setCheck(undefined); }}>
						{checks === "on" ? "Turn off section checks" : "Turn on section checks"}
					</button>
				</>}
			</div></details>
			<button ref={toggle} aria-expanded={panel} onClick={() => {
				setCheck(undefined); setPanel(!panel);
				if (!panel) requestAnimationFrame(() => close.current?.focus());
			}}>Keating</button>
		</header>
		{find && <div role="search" className="rd-find">
			<input autoFocus type="search" aria-label="Find in paper" value={query} onChange={e => setQuery(e.target.value)}
				onKeyDown={e => { if (e.key === "Enter") findHit(hit + (e.shiftKey ? -1 : 1)); }} />
			<span aria-live="polite">{results.length ? hit + 1 : 0} of {results.length}</span>
			<button aria-label="Previous" onClick={() => findHit(hit - 1)}>↑</button><button aria-label="Next" onClick={() => findHit(hit + 1)}>↓</button>
			<button aria-label="Close search" onClick={() => setFind(false)}>×</button>
			{original && hitText && <small>p. {hitText.page} · {hitText.text.slice(Math.max(0, hitText.text.toLowerCase().indexOf(query.toLowerCase()) - 40)).slice(0, 140)}</small>}
		</div>}
		<div className="rd-body">
			<SessionRail activeSessionId={"section-" + section} onOpen={jump} sections={{
				expanded: !panel,
				skip: signedIn ? index => mark(index, "skipped") : undefined,
				paper: sections.map(({ name, page }, i) => {
					const references = i === sections.length - 1;
					const title = (i && !references ? i + " " : "") + name;
					const mark = signedIn && !references ? states[i] : "unstarted";
					const state = references ? "References" : marks[mark][1];
					const label = title + ", page " + page + (references ? "" : ", " + state);
					return { id: "section-" + i, title, page, state, mark, label, symbol: references ? "§" : marks[mark][0] };
				}),
			}} />
			<main ref={scroll} data-reader-selection="" onScroll={track} aria-label="Paper" onKeyDown={event => {
				if (event.key === "." && !event.repeat) openTab("Chat");
				if (event.key === "Enter" && (event.target as HTMLElement).dataset.paragraph) keyboardMoves(event.target as HTMLElement);
			}}>
				{!book && <p role="status">{failed ? <a href={pdfUrl}>Unable to load reader. Open PDF</a> : "Opening paper…"}</p>}
				{book?.pages.map(p => {
					let current = Math.max(0, sections.findLastIndex(s => s.page < p.number));
					const id = pageId(p.number);
					return <article data-reader-page="" id={id} key={id} data-page={p.number} {...quoteAttributes(p.number, sections[current].name)}
						style={original ? { width: zoom * 100 + "%" } : { maxWidth: 780, fontSize: "max(10px," + zoom * .9 + "rem)" }}>
						{original ? <>
							{sections.map((s, i) => s.page === p.number && <span key={i} data-section={i} id={"section-" + i}
								style={{ position: "absolute", top: (i ? (p.lines.find(l => l.text === s.name)?.y ?? 0) / p.height * 100 : 0) + "%" }} />)}
							<DocumentReader pages={book.pdf} page={p} />
						</> : <div className="rd-copy">
							<small data-quote-exclude="">p. {p.number}</small>
							{p.markdown.split("\n\n").map((text, i) => {
								const heading = p.number === 1 && !i ? 0 : sections.findIndex(s => s.name === text && s.page === p.number);
								if (heading >= 0) current = heading;
								const Tag = heading >= 0 ? "h2" : "p";
								const annotation = signedIn && saved.find(item => item.quote.source.id === id && text.includes(item.quote.exact));
								const found = hitText && hitText.page === p.number && hitText.paragraph === i;
								return <div key={i} id={id + "-" + i} tabIndex={0} data-paragraph="true" data-index={current} aria-keyshortcuts="Enter"
									title="Press Enter for passage moves" data-highlight={found ? "find" : annotation && annotation.kind}>
									<Tag id={heading >= 0 ? "section-" + heading : undefined} data-section={heading >= 0 ? heading : undefined}>
										{p.number === 15 ? text : <PaperPassage text={text} bibliography={book.pages[14].markdown} jump={() => jump("section-7")} />}
									</Tag>
								</div>;
							})}
						</div>}
					</article>;
				})}
			</main>
			{check !== undefined && !panel && !selection && <section className="rd-check">
				{checks === "offered" ? <>
					<h2>Want a one-line check at the end of each section?</h2>
					<button onClick={() => setChecks("on")}>Yes</button>
					<button onClick={() => { setChecks("off"); setCheck(undefined); }}>No thanks</button>
				</> : skips >= 3 ? <>
					<h2>Turn section checks off?</h2>
					<button onClick={() => { setChecks("off"); setCheck(undefined); setSkips(0); }}>Turn off</button>
					<button onClick={() => { setSkips(0); setCheck(undefined); }}>Keep checks</button>
				</> : <>
					<h2>Why did the paper need §{check}? Say what it fixes, and how.</h2>
					<input aria-label="One-line answer" value={response} onChange={e => setResponse(e.target.value)} />
					<button disabled={!response.trim()} onClick={() => {
						setPending({ text: "Check my explanation of why the paper needed §" + check + ": " + response, check });
						setSkips(0); openTab("Chat");
					}}>Check it</button>
					<button onClick={() => { setCheck(undefined); setSkips(0); }}>Later</button>
					<button onClick={() => { mark(check, "skipped"); setSkips(skips + 1); if (skips < 2) setCheck(undefined); }}>Skip</button>
				</>}
			</section>}
			<aside hidden={!panel} aria-label="Keating" onKeyDown={event => {
				if (!event.defaultPrevented && event.key === "Escape") { setPanel(false); toggle.current?.focus(); }
			}}>
				<header><strong>Keating</strong>{signedIn && <small>only you see this chat · via {provider || (access === "account" ? "Not Organic" : access)}</small>}
					<button ref={close} aria-label="Close Keating" onClick={() => { setPanel(false); toggle.current?.focus(); }}>×</button></header>
				{signedIn ? <>
					<div className="rd-tabs" role="tablist" aria-label="Keating tools">{tabs.map((name, index) =>
						<button key={name} id={"rd-tab-" + index} role="tab" aria-selected={tab === name} aria-controls={"rd-pane-" + index} tabIndex={tab === name ? 0 : -1}
							onKeyDown={event => {
								if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
								event.preventDefault();
								const n = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : (index + (event.key === "ArrowLeft" ? -1 : 1) + tabs.length) % tabs.length;
								openTab(tabs[n]); document.getElementById("rd-tab-" + n)?.focus();
							}} onClick={() => openTab(name)}>{name}</button>)}</div>
					{resume && <section className="rd-resume">
						<strong>You stopped at §{resume.section}, p. {resume.page}.</strong>
						{question && <p>{question}</p>}
						{saved.filter(item => item.kind === "lost").map((item, i) => <button key={i} onClick={() => { setResume(null); goQuote(item.quote); }}>? {item.quote.exact}</button>)}
						<button onClick={() => { jump(resume.paragraph); setResume(null); }}>Pick up at p. {resume.page}</button>
						{question && <button onClick={() => openTab("Chat")}>Answer the open question</button>}
						<button onClick={() => { jump("section-" + resume.section); setResume(null); }}>Start §{resume.section} again</button>
					</section>}
					<div hidden={tab !== "Chat" || !!resume} className="rd-chat" role="tabpanel" id="rd-pane-0" aria-labelledby="rd-tab-0">
						{book && <PaperChat pages={book.pages} request={pending} consumed={() => setPending(null)} jump={n => jump(pageId(n))}
							keyProvider={access === "account" ? undefined : access} setProvider={setProvider} intent={intent} change={setIntent}
							keepReading={() => setPanel(false)} section={section} questionSection={questionSection} onTold={index => mark(index, "told")} checked={index => { mark(index, "checked"); playCue("reader.section.complete"); }} onQuestion={(value, index) => {
								if (value !== question) { setQuestion(value); setQuestionSection(index); }
							}} />}
					</div>
					{tabs.slice(1).map((name, i) => <div key={name} role="tabpanel" id={"rd-pane-" + (i + 1)} aria-labelledby={"rd-tab-" + (i + 1)} hidden={tab !== name} className="rd-notes">
						{!i && attempt && <form onSubmit={event => {
							event.preventDefault();
							if (!answer.trim()) return;
							playCue("reader.passage.save");
							setSaved(old => [...old, { quote: attempt.quote, section: attempt.section, kind: "explained", answer }]);
							mark(attempt.section, "explained"); setAttempt(null);
						}}>
							<blockquote>{attempt.quote.exact}</blockquote>
							<label>Say it in my words<textarea required value={answer} onChange={event => setAnswer(event.target.value)} /></label>
							<button disabled={!answer.trim()}>Save explanation</button>
						</form>}
						{!i && <label>Notes on this device<textarea value={notes} onChange={event => setNotes(event.target.value)} /></label>}
						{saved.filter(item => !i || item.answer).map((item, j) => <section key={j}>
							<button onClick={() => goQuote(item.quote)}>{item.quote.source.label} · {item.quote.exact}</button><p>{item.answer}</p>
						</section>)}
					</div>)}
				</> : <div className="rd-sign"><h2>Read freely. Sign in to think it through with Keating.</h2>
					<p>The paper, the contents and Read mode are open to everyone. Keating's questions, your notes and the rail's progress need an account or your own model key.</p>
					<button onClick={async () => { if (await promptNotOrganicAccess({ allowSignIn: true }) && await hasNotOrganicProductSession()) setAccess("account"); }}>Sign in with Not Organic</button>
					<button aria-expanded={keys} onClick={() => setKeys(!keys)}>Use my own API key</button>
					{keys && ["openai", "google", "inception"].map(name => <button key={name} onClick={async () => {
						if (await promptKeatingApiKey(name)) setAccess(name);
					}}>{name}</button>)}
					<KeatingApiKeyPromptDialog />
				</div>}
			</aside>
		</div>
		{selection && scroll.current && <Moves selection={selection} host={scroll.current} locked={!signedIn} pick={pick} dismiss={() => setSelection(null)} />}
	</div>;
}
