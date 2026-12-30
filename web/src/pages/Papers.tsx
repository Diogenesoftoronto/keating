import { useEffect, useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { authorLine, readingMinutes, refFromPath, type IndexedPaper, type OpenPaperIndex, type PaperGroup } from "../../../shared/papers/index.js";
import { codeLink, LEVELS } from "../components/papers/AboutView";
import { plural } from "../components/papers/desk";
import { OpenPaper } from "../components/papers/OpenPaper";
import { AppBar, Button, ButtonLink, Chip, ConfirmDialog, IconButton, Loading, Meter } from "../design-system/kit";
import { useSeo } from "../hooks/useSeo";
import { isOwn, paperSplat } from "../keating/papers/address";
import { loadIndex } from "../keating/papers/library";
import { summarise, type PaperProgress } from "../keating/papers/progress";
import { forgetFile, forgetPaper, loadShelf, refOfKey, wholeIndex, type ShelfEntry } from "../keating/papers/shelf";
import "../components/papers/papers.css";

const HOW_TO_ADD = "https://github.com/Diogenesoftoronto/keating/blob/main/docs/open-papers.md";
const SHOWN = 6;

const said = ({ read, sections, answered, right, due }: ReturnType<typeof summarise>) => [sections ? `${read} of ${plural(sections, "section")}` : "", answered ? `${right} of ${plural(answered, "answer")} right` : "", due ? `${due} due` : ""].filter(Boolean).join(" · ");

function Shelf({ entries, forget }: { entries: readonly ShelfEntry[]; forget(entry: ShelfEntry): void }) {
	const [all, setAll] = useState(false);
	return <section className="pp-shelf" aria-labelledby="pp-shelf"><h2 id="pp-shelf">Carry on</h2>
		<ul>{entries.slice(0, all ? undefined : SHOWN).map((entry) => <li key={entry.key}>
			<Link {...(isOwn(entry.ref) ? { to: "/paper/read" } : { to: "/papers/$", params: { _splat: paperSplat(entry.ref) } })}>
				<b>{entry.title}</b>{entry.authors && <small>{entry.authors}</small>}
				<Meter label={`Read of ${entry.title}`} value={entry.summary.read} max={Math.max(1, entry.summary.sections)} />
				<span>{said(entry.summary) || "Not read yet"}</span>
			</Link>
			<IconButton size="sm" glyph="trash" label={`Remove ${entry.title} from this device`} onClick={() => forget(entry)} />
		</li>)}</ul>
		{!all && entries.length > SHOWN && <Button size="sm" variant="ghost" onClick={() => setAll(true)}>Show all {entries.length}</Button>}
	</section>;
}

function Entry({ entry, position, progress }: { entry: IndexedPaper; position: number; progress?: PaperProgress }) {
	const ref = refOfKey(entry.key) ?? refFromPath(entry.key.replace(":", "/"));
	const summary = summarise(progress, Date.now());
	const started = summary.read > 0 || summary.answered > 0 || summary.predicted;
	return <li className="pp-entry" data-started={started || undefined}>
		<span className="pp-order" aria-label={`Number ${position} in the suggested order`}>{position}</span>
		<div className="pp-entry-name"><h3><Link to="/papers/$" params={{ _splat: paperSplat(ref!) }}>{entry.title}</Link></h3><small>{authorLine(entry.authors, 2)} · {entry.year} · {entry.venue}</small></div>
		<div className="pp-entry-why"><p>{entry.summary}</p>{entry.after[0] && <p className="pp-faint">Afterwards you can explain {entry.after[0].replace(/^./, (letter) => letter.toLowerCase()).replace(/\.$/, "")}.</p>}</div>
		<div className="pp-entry-size">
			<span>{LEVELS[entry.level]}</span>
			<span>{plural(entry.pages, "page")}, {readingMinutes(entry.words)} min · {plural(entry.questions, "question")}</span>
			{entry.readers.length > 0 && <span>Compared with the paper by {entry.readers.length === 1 ? "a person" : `${entry.readers.length} people`}</span>}
			<a href={entry.licence.url} target="_blank" rel="noreferrer">{entry.licence.name}</a>
			{entry.code.flatMap((address) => codeLink(address) ?? []).slice(0, 1).map((code) => <a key={code.to} href={code.to}>Its code</a>)}
			{started && <b>{said(summary) || "You made a guess"}</b>}
		</div>
	</li>;
}

function Group({ group, papers, progress }: { group: PaperGroup; papers: readonly IndexedPaper[]; progress(entry: IndexedPaper): PaperProgress | undefined }) {
	return <section className="pp-group" aria-labelledby={`about-${group.id}`} id={group.id} tabIndex={-1}>
		<header><h2 id={`about-${group.id}`}>{group.question}</h2><p>{group.about}</p></header>
		<ol>{papers.map((entry) => <Entry key={entry.slug} entry={entry} position={group.papers.indexOf(entry.slug) + 1} progress={progress(entry)} />)}</ol>
	</section>;
}

/** The index is data anyone may take, so the page gives it whole. */
function TakeIt({ index }: { index: OpenPaperIndex }) {
	const [done, setDone] = useState<number>();
	const [failed, setFailed] = useState(false);
	const take = async () => {
		setFailed(false);
		setDone(0);
		try {
			const link = document.createElement("a");
			link.href = URL.createObjectURL(await wholeIndex(index, setDone));
			link.download = "keating-open-papers.json";
			link.click();
			setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
		} catch { setFailed(true); }
		setDone(undefined);
	};
	const byModel = index.papers.filter((paper) => paper.writer.is === "model").length;
	const compared = index.papers.filter((paper) => paper.readers.length > 0).length;
	return <section className="pp-take" aria-labelledby="pp-take"><h2 id="pp-take">The index is yours too</h2>
		<p>{index.about}</p>
		<p>{byModel ? `An AI model wrote what it says about ${byModel === index.papers.length ? "" : `${byModel} of `}these ${plural(index.papers.length, "paper")}, and the questions on them. ` : ""}{compared ? `A person has compared that with the paper for ${compared} of them.` : "No person has compared any of that with the papers yet."} If you know one of these papers, the guide says how you can.</p>
		<p>Its text is under <a href={index.licence.url} target="_blank" rel="noreferrer">{index.licence.name}</a>. The papers keep their own licences, each checked at its source.</p>
		<div className="pp-actions"><Button glyph="down" busy={done !== undefined} onClick={() => void take()}>{done === undefined ? "Download the whole index" : `Gathering ${done} of ${index.papers.length}`}</Button><ButtonLink href={HOW_TO_ADD} target="_blank" rel="noreferrer" variant="ghost" glyph="plus">How to add a paper</ButtonLink></div>
		{failed && <p role="alert">The index could not be gathered. Try again when you are connected.</p>}
	</section>;
}

/** Where reading a paper starts: any paper by its link, or one of an open index, grouped by what it helps to answer. */
export function Papers() {
	useSeo({ title: "Papers worth learning from, and any paper by its link | Keating", description: "Paste a link to a paper on arXiv, bioRxiv, PubMed Central or anywhere else, or pick one from an open index grouped by question. Keating opens it with its sections, sources and figures at hand, and questions settled by its own words." });
	const [index, setIndex] = useState<OpenPaperIndex>();
	const [missing, setMissing] = useState(false);
	const [shelf, setShelf] = useState<{ entries: ShelfEntry[]; records: PaperProgress[] }>({ entries: [], records: [] });
	const [field, setField] = useState<string>();
	const [forgetting, setForgetting] = useState<ShelfEntry>();
	const [shelved, setShelved] = useState(false);
	useEffect(() => {
		loadIndex().then(setIndex, () => setMissing(true));
		void loadShelf(Date.now()).then((found) => { setShelf(found); setShelved(true); });
	}, []);
	// A link to one of the questions arrives before the list does, so it is followed once everything above it is in place.
	useEffect(() => {
		const target = index && shelved ? document.getElementById(location.hash.slice(1)) : null;
		target?.focus({ preventScroll: true });
		target?.scrollIntoView();
	}, [index, shelved]);
	const fields = useMemo(() => {
		const counts = new Map<string, number>();
		for (const { field: name } of index?.papers ?? []) counts.set(name, (counts.get(name) ?? 0) + 1);
		return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
	}, [index]);
	const progress = (entry: IndexedPaper) => shelf.records.find((record) => [entry.key, ...entry.also].some((key) => record.keys.includes(key)));
	const groups = (index?.groups ?? []).map((group) => ({ group, papers: group.papers.flatMap((slug) => index!.papers.find((paper) => paper.slug === slug && (!field || paper.field === field)) ?? []) })).filter(({ papers }) => papers.length > 0);
	const remove = (how: typeof forgetFile | typeof forgetPaper) => {
		if (!forgetting) return;
		setForgetting(undefined);
		void how(forgetting).catch(() => undefined).then(() => loadShelf(Date.now())).then(setShelf);
	};
	return <div className="pp-gallery">
		<AppBar isSection title="Papers" subtitle="Read research, and check what you took from it" />
		<main>
			<header className="pp-hero"><h1>Read any paper</h1>
				<p>Paste a link. Keating opens the paper with its sections, sources and figures at hand. You guess what it found, read, and answer questions that its own words settle.</p>
				<OpenPaper /></header>
			{shelf.entries.length > 0 && <Shelf entries={shelf.entries} forget={setForgetting} />}
			{index ? <>
				<header className="pp-list-head"><h2>Papers worth learning from</h2><p>{plural(index.papers.length, "paper")}, all free to read and share, grouped by the question they help to answer. Inside a group, the first is the best one to begin with.</p>
					<nav aria-label="Questions"><ul>{groups.map(({ group }) => <li key={group.id}><a href={`#${group.id}`}>{group.question}</a></li>)}</ul></nav>
					{fields.length > 1 && <div role="group" aria-label="Field">{fields.map(([name, count]) => <Chip as="button" key={name} selected={field === name} count={count} onClick={() => setField(field === name ? undefined : name)}>{name}</Chip>)}</div>}</header>
				{groups.map(({ group, papers }) => <Group key={group.id} group={group} papers={papers} progress={progress} />)}
				<TakeIt index={index} />
			</> : missing ? <p className="pp-notice">The list of papers could not be loaded. Opening a paper by its link still works.</p> : <Loading label="Fetching the list" />}
		</main>
		{forgetting && <ConfirmDialog open title={forgetting.kept ? "Remove this paper from this device?" : "Forget what you did with this paper?"}
			description={`${forgetting.kept ? "Removing the file leaves what you read, wrote and answered, and it comes back when you open the paper again. What you did can go as well, for good." : "What you read, wrote and answered goes for good."} Conversations about the paper stay in your chats.`}
			confirmLabel={forgetting.kept ? "Remove the file" : "Forget it"} onConfirm={() => remove(forgetting.kept ? forgetFile : forgetPaper)} onCancel={() => setForgetting(undefined)}>
			{forgetting.kept && <Button variant="ghost" onClick={() => remove(forgetPaper)}>Remove both</Button>}</ConfirmDialog>}
	</div>;
}
