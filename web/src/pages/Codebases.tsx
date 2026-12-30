import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { galleryRepo, parseRepoRef, type GalleryCatalogue, type GalleryEntry } from "../../../shared/codebase/index.js";
import { ForgeMark } from "../components/codebase/ForgeMark";
import { ago, languageName, plural } from "../components/codebase/labels";
import { KeatingGlyph } from "../design-system/glyphs";
import { AppBar, Button, ButtonLink, Chip, ConfirmDialog, IconButton, Loading, Meter } from "../design-system/kit";
import { useSeo } from "../hooks/useSeo";
import { codeSplat, repositoryKey, repositoryName, repositorySplat, savedSplat } from "../keating/codebase/address";
import { loadCatalogue } from "../keating/codebase/library";
import type { CodebaseProgress } from "../keating/codebase/progress";
import { deleteCodebase, listCodebases, listProgress, type ShelfEntry } from "../keating/codebase/store";
import "../components/codebase/codebase.css";

/** What a learner has done with a repository, from progress alone: its documents may no longer be on this device. */
function done(progress: CodebaseProgress | undefined, stops: number) {
	const answers = Object.values(progress?.questions ?? {});
	return { read: Math.min(stops, Object.keys(progress?.stops ?? {}).length), answered: answers.length, right: answers.filter((answer) => answer.right).length, due: answers.filter((answer) => answer.srs.dueAt <= Date.now()).length };
}

/** Paste a link, a shorthand, an id or a git address: any of them opens. */
function OpenForm() {
	const navigate = useNavigate();
	const [value, setValue] = useState("");
	const [problem, setProblem] = useState<string>();
	function open(event: FormEvent) {
		event.preventDefault();
		const parsed = parseRepoRef(value);
		if (!parsed.ok) return setProblem(parsed.message);
		const { lines } = parsed.ref;
		void navigate({ to: "/code/$", params: { _splat: codeSplat(parsed.ref) }, hash: lines ? `L${lines.start}-L${lines.end}` : undefined });
	}
	return <form className="cb-open" onSubmit={open}>
		<label htmlFor="cb-open">A public repository on GitHub, Tangled or Radicle</label>
		<div><KeatingGlyph name="link" size={18} /><input id="cb-open" type="text" inputMode="url" autoComplete="off" autoCapitalize="off" spellCheck={false} autoFocus placeholder="github.com/owner/repository" value={value} aria-invalid={problem !== undefined || undefined} aria-describedby="cb-open-help" onChange={(event) => { setValue(event.currentTarget.value); setProblem(undefined); }} />
			<Button type="submit" variant="primary" disabled={!value.trim()}>Open</Button></div>
		<p id="cb-open-help" role={problem ? "alert" : undefined}>{problem ?? <>Paste <code>github.com/owner/name</code>, <code>tangled.org/handle/name</code> or <code>rad:z…</code>, or a link there to a folder, a file, a commit, a pull request or a patch. Putting <code>{typeof window === "undefined" ? "keating.help" : window.location.host}/code/</code> in front of any of these addresses lands here too.</>}</p>
	</form>;
}

function Shelf({ entries, progress, forget }: { entries: ShelfEntry[]; progress: ReadonlyMap<string, CodebaseProgress>; forget(entry: ShelfEntry): void }) {
	return <section className="cb-shelf" aria-labelledby="cb-shelf"><h2 id="cb-shelf">Carry on</h2>
		<ul>{entries.map((entry) => {
			const { read, due } = done(progress.get(entry.key), entry.stops);
			const name = repositoryName(entry.repo);
			return <li key={entry.key}>
				<Link to="/code/$" params={{ _splat: savedSplat(entry) }}>
					<b>{name}</b>{entry.repo.subpath && <small>{entry.repo.subpath}</small>}
					<Meter label={`Tour of ${name}`} value={read} max={Math.max(1, entry.stops)} />
					<span>{read} of {plural(entry.stops, "stop")}{due > 0 && ` · ${due} due`}</span><small><ForgeMark kind={entry.repo.kind} /> · Opened {ago(entry.openedAt)}</small>
				</Link>
				<IconButton size="sm" glyph="trash" label={`Remove ${name} from this device`} onClick={() => forget(entry)} />
			</li>;
		})}</ul></section>;
}

/** One line of the reading list: what it is, why it is worth reading, and how big a sitting it is. */
function Entry({ entry, progress }: { entry: GalleryEntry; progress?: CodebaseProgress }) {
	const { read, answered, right } = done(progress, entry.stops);
	const total = entry.languages.reduce((sum, share) => sum + share.lines, 0) || 1;
	const started = read > 0 || answered > 0;
	const repo = galleryRepo(entry);
	return <li className="cb-entry" data-started={started || undefined}>
		<div className="cb-entry-name"><h3><Link to="/code/$" params={{ _splat: repositorySplat(repo) }}>{entry.owner && <span>{entry.owner}/</span>}{entry.name}</Link></h3><small><ForgeMark kind={repo.kind} /> · {entry.license.replaceAll(" OR ", " or ")}</small></div>
		<div className="cb-entry-why"><p>{entry.reason}</p><ul aria-label="What it teaches">{entry.teaches.map((topic) => <li key={topic}>{topic}</li>)}</ul></div>
		<div className="cb-entry-size">
			{entry.languages.length > 1 && <div className="cb-shares" role="img" aria-label={entry.languages.map((share) => `${languageName(share.language)} ${Math.round(share.lines / total * 100)}%`).join(", ")}>{entry.languages.map((share, index) => <i key={share.language} data-n={index} style={{ flexGrow: share.lines / total }} />)}</div>}
			<span>{entry.languages.slice(0, 2).map((share) => languageName(share.language)).join(", ")} · {entry.lines.toLocaleString()} lines</span>
			<span>{started ? `${read} of ${entry.stops} stops read${answered ? ` · ${right} of ${answered} answers right` : ""}` : `${plural(entry.stops, "stop")} · ${plural(entry.questions, "question")}`}</span>
		</div>
	</li>;
}

/** Where learning a codebase starts: any public repository by its link, or one from the reading list. */
export function Codebases() {
	useSeo({ title: "Learn any codebase — guided tours, questions and change reviews | Keating", description: "Paste a link to a public repository on GitHub, Tangled or Radicle, and Keating turns it into a guided tour, a map, questions settled by the code, and a tutor that cites the lines it means." });
	const [catalogue, setCatalogue] = useState<GalleryCatalogue>();
	const [missing, setMissing] = useState(false);
	const [shelf, setShelf] = useState<ShelfEntry[]>([]);
	const [progress, setProgress] = useState<ReadonlyMap<string, CodebaseProgress>>(new Map());
	const [language, setLanguage] = useState<string>();
	const [forgetting, setForgetting] = useState<ShelfEntry>();
	useEffect(() => {
		loadCatalogue().then(setCatalogue, () => setMissing(true));
		void listCodebases().then(setShelf, () => undefined);
		void listProgress().then(setProgress, () => undefined);
	}, []);
	const languages = useMemo(() => {
		const counts = new Map<string, number>();
		for (const entry of catalogue?.repositories ?? []) { const [first] = entry.languages; if (first) counts.set(first.language, (counts.get(first.language) ?? 0) + 1); }
		return [...counts].sort((a, b) => b[1] - a[1]);
	}, [catalogue]);
	const shown = (catalogue?.repositories ?? []).filter((entry) => !language || entry.languages[0]?.language === language);
	const remove = (withProgress: boolean) => {
		if (!forgetting) return;
		setForgetting(undefined);
		// The page shows what is there afterwards, which is the repository itself when it could not be removed.
		void deleteCodebase(forgetting.key, { progress: withProgress }).catch(() => undefined).then(() => {
			void listCodebases().then(setShelf, () => undefined);
			void listProgress().then(setProgress, () => undefined);
		});
	};
	return <div className="cb-gallery">
		<AppBar title="Codebases" subtitle="Learn how real software works"><ButtonLink href="/chat" glyph="message" data-collapse="">Chat</ButtonLink></AppBar>
		<main>
			<header className="cb-hero"><h1>Learn any codebase</h1>
				<p>Paste a link. Keating reads the repository, then takes you through it: where it starts, what leans on what, and why each part is there. It asks you questions the code itself can settle.</p>
				<OpenForm /></header>
			{shelf.length > 0 && <Shelf entries={shelf} progress={progress} forget={setForgetting} />}
			<section aria-labelledby="cb-list" className="cb-list"><header><h2 id="cb-list">Worth reading</h2><p>Public repositories Keating has already read. They open at once.</p>
				{languages.length > 1 && <div role="group" aria-label="Main language">{languages.map(([id, count]) => <Chip as="button" key={id} selected={language === id} count={count} onClick={() => setLanguage(language === id ? undefined : id)}>{languageName(id)}</Chip>)}</div>}</header>
				{catalogue ? <ul>{shown.map((entry) => <Entry key={repositoryKey(entry)} entry={entry} progress={progress.get(repositoryKey(entry))} />)}</ul>
					: missing ? <p className="cb-problem">The reading list could not be loaded. Opening a repository by its link still works.</p> : <Loading label="Fetching the list" />}
			</section>
		</main>
		{forgetting && <ConfirmDialog open title={`Remove ${forgetting.repo.name} from this device?`}
			description="Removing the code leaves what you read and answered, and it comes back when you open the repository again. What you did, and the films you asked for, can go as well, for good. Conversations about it stay in your chats."
			confirmLabel="Remove the code" onConfirm={() => remove(false)} onCancel={() => setForgetting(undefined)}>
			<Button variant="ghost" onClick={() => remove(true)}>Remove both</Button></ConfirmDialog>}
	</div>;
}
