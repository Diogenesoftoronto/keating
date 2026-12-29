import { useMemo, type ReactNode } from "react";
import type { IndexedFile, SymbolKind } from "../../../../shared/codebase/index.js";
import { KeatingGlyph } from "../../design-system/glyphs";
import { Button, Eyebrow } from "../../design-system/kit";
import { outline, type FileUse, type OutlineNode } from "../../keating/codebase/navigate";
import { questionsFor } from "../../keating/codebase/practice";
import { CodeSpans } from "../lesson/CodeSpans";
import type { CodeRange } from "./code-text";
import { useDesk } from "./desk";
import { languageName } from "./labels";
import { PartStory } from "./story/PartStory";
import { WhyNote } from "./WhyNote";

const MARKS: Partial<Record<SymbolKind, string>> = { function: "ƒ", method: "ƒ", class: "C", interface: "I", struct: "S", enum: "E", trait: "T", type: "T", constant: "=", variable: "=", module: "M", macro: "!", heading: "#" };
/** Longer lists open on request, so a file everything uses does not push the rest away. */
const SHOWN = 6;

function Outline({ nodes, path, line }: { nodes: OutlineNode[]; path: string; line?: number }) {
	const { open } = useDesk();
	return <ul className="cb-outline">{nodes.map(({ symbol, children }) => <li key={`${symbol.name}:${symbol.line}`}>
		<button type="button" aria-current={line !== undefined && symbol.line === line ? "true" : undefined} title={symbol.doc ?? symbol.signature} onClick={() => open({ path, startLine: symbol.line, endLine: symbol.endLine })}>
			<i data-kind={symbol.kind} role="img" aria-label={symbol.kind}>{MARKS[symbol.kind] ?? "·"}</i><span>{symbol.name}</span><small>{symbol.line}</small></button>
		{children.length > 0 && <Outline nodes={children} path={path} line={line} />}
	</li>)}</ul>;
}

function Links({ title, uses }: { title: string; uses: FileUse[] }) {
	const { open } = useDesk();
	const row = (use: FileUse) => <li key={`${use.path}:${use.line}`}><button type="button" onClick={() => open({ path: use.path })}><span>{use.path}</span>{use.names.length > 0 && <small>{use.names.join(", ")}</small>}</button></li>;
	if (!uses.length) return null;
	return <section><h4>{title} <span>{uses.length}</span></h4><ul className="cb-links">{uses.slice(0, SHOWN).map(row)}</ul>
		{uses.length > SHOWN && <details className="cb-more"><summary>{uses.length - SHOWN} more</summary><ul className="cb-links">{uses.slice(SHOWN).map(row)}</ul></details>}
	</section>;
}

/** What a file is for, why it is there, what is in it, and what it is connected to. `looking` is the part of it the learner has picked out or opened. */
export function FileNote({ file, line, looking }: { file: IndexedFile; line?: number; looking?: CodeRange }) {
	const desk = useDesk();
	const { navigator: { index, uses, usedBy }, tour } = desk;
	const module = index.modules[file.module];
	const nodes = useMemo(() => outline(file), [file]);
	const position = useMemo(() => index.files.indexOf(file), [index, file]);
	const tested = useMemo(() => index.files.filter((other) => other.covers?.includes(position)).map((other) => ({ path: other.path, line: 1, names: [] })), [index, position]);
	const tests = new Set(tested.map((use) => use.path));
	const covers = (file.covers ?? []).map((target) => ({ path: index.files[target]!.path, line: 1, names: [] }));
	const stops = tour.stops.filter((stop) => stop.path === file.path);
	const questions = questionsFor(desk.questions, { path: file.path }).length;
	const entry = index.entryPoints.filter((point) => point.file === position);
	const facts: ReactNode[] = [file.language && languageName(file.language), `${file.lines.toLocaleString()} lines`].filter(Boolean);
	return <article className="cb-note" aria-label={`About ${file.path}`}>
		<Eyebrow>{facts.map((fact, index) => <span key={index}>{index > 0 && " · "}{fact}</span>)}</Eyebrow>
		<h3>{file.path.split("/").pop()}</h3>
		{file.summary && <p className="cb-why"><CodeSpans text={file.summary} /></p>}
		{entry.map((point) => <p key={point.name} className="cb-fact"><KeatingGlyph name="play" size={13} /> <span><CodeSpans text={point.reason} /></span></p>)}
		{module && <p className="cb-fact"><KeatingGlyph name="folder" size={13} /> <span>Part of <button type="button" className="cb-link" onClick={() => desk.openModule(module.path)}>{module.path === "." ? "the top folder" : module.path}</button>{module.purpose && <>: <CodeSpans text={module.purpose} /></>}</span></p>}
		<div className="cb-actions">
			{questions > 0 && <Button size="sm" glyph="quiz" onClick={() => desk.practise({ path: file.path })}>Quiz me on it ({questions})</Button>}
			<Button size="sm" variant="ghost" glyph="message" onClick={() => desk.ask({ lines: { path: file.path, startLine: 1, endLine: file.lines } })}>Ask about it</Button>
		</div>
		<WhyNote file={file} lines={looking} />
		{desk.story && <PartStory id={file.path} />}
		{stops.length > 0 && <section><h4>On the tour</h4><ul className="cb-links">{stops.map((stop) => <li key={stop.id}><button type="button" onClick={() => desk.openStop(stop.id)}><span>{tour.stops.indexOf(stop) + 1}. <CodeSpans text={stop.title} /></span></button></li>)}</ul></section>}
		{nodes.length > 0 && <section><h4>In this file</h4><Outline nodes={nodes} path={file.path} line={line} />{file.symbolsOmitted ? <p className="cb-faint">{file.symbolsOmitted} smaller names are not listed.</p> : null}</section>}
		<Links title="Used by" uses={usedBy(file.path).filter((use) => !tests.has(use.path))} />
		<Links title="Uses" uses={uses(file.path)} />
		<Links title="Tested by" uses={tested} />
		<Links title="Tests" uses={covers} />
		{file.external && file.external.length > 0 && <section><h4>Packages</h4><p className="cb-packages">{file.external.map((name) => <code key={name}>{name}</code>)}</p></section>}
	</article>;
}
