import { IntervalPlot } from "../design-system/charts";
import { useId, useEffect, useMemo, useState } from "react";
import { usePostHog } from "@posthog/react";

import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { Model } from "@earendil-works/pi-ai";
import { useSeo } from "../hooks/useSeo";
import { getInitPromise, keatingStorage, sessions } from "../hooks/keating-storage";
import type { FeedbackEntry, QuizResultRecord } from "../keating/storage";
import { sessionUsage } from "../hooks/session-metadata";
import type { SessionData } from "../types/session";
import { inferBrowserLearnerTurnSignal } from "../keating/core";
import { learnerWords } from "../../../shared/learner-words";
import { answeredCards, quizEvidenceScore } from "../keating/quiz-evidence";
import { listCachedSharedSessions, type SharedModelInfo } from "../keating/shared-sessions";
import { downloadTextFile } from "../lib/browser-download";
import { describeRanking, meanInterval, rankByEvidence, type RankResult, type ScoreInterval } from "../keating/bench-stats";


import { useMotionAllowed } from "../design-system/motion";
import "./bench.css";
import { Button, Loading, EmptyState, Card, Chip, DefinitionList, IconButton, Eyebrow, Note, Segmented } from "../design-system/kit";
import { KeatingGlyph } from "../design-system/glyphs";
import { LearningShell } from "../components/LearningInsightsHeader";

type BenchmarkSource = "shared" | "local" | "all";

interface SessionSample {
	id: string;
	title: string;
	source: "shared" | "local";
	createdAt: string;
	model?: SharedModelInfo;
	messages: AgentMessage[];
}

/** What the saved sessions of one model hold. Counts and shares of records, never a guess at what nobody recorded. */
interface ModelAggregate {
	key: string;
	name: string;
	provider: string;
	sessions: number;
	sharedSessions: number;
	localSessions: number;
	turns: number;
	tokens: number;
	cost: number;
	latestAt: string;
	/** One entry per graded quiz or question card: the share that was right, and when it was handed in. */
	checks: Array<{ share: number; at: number }>;
	/** Ratings the learner gave, and remarks read as a reaction by their wording. */
	ratings: Reactions;
	remarks: Reactions;
}

interface BenchmarkData {
	samples: SessionSample[];
	quizRecords: QuizResultRecord[];
	feedbackEntries: FeedbackEntry[];
}

type FeedbackSignal = FeedbackEntry["signal"];
type Reactions = Record<FeedbackSignal, number> & { latest: number | null };

const noReactions = (): Reactions => ({ "thumbs-up": 0, "thumbs-down": 0, confused: 0, latest: null });
const reactionCount = (reactions: Reactions) => reactions["thumbs-up"] + reactions["thumbs-down"] + reactions.confused;
function addReaction(reactions: Reactions, signal: FeedbackSignal, at: number | undefined) {
	reactions[signal] += 1;
	if (at !== undefined) reactions.latest = Math.max(reactions.latest ?? at, at);
}

/** A sentence of the learner's that was read as a reaction to the reply before it. */
interface Remark {
	id: string;
	sessionTitle: string;
	source: SessionSample["source"];
	signal: FeedbackSignal;
	text: string;
	at?: number;
}

/** Graded quizzes and questions a model needs before it is compared with another. */
const CHECKS_TO_RANK = 20;

function serializeModel(model: Model<any> | SharedModelInfo | undefined): SharedModelInfo {
	return {
		provider: model?.provider ?? "unknown",
		id: model?.id ?? "unlabeled-model",
		name: model?.name ?? model?.id ?? "Unlabeled model",
		api: "api" in (model ?? {}) ? (model as SharedModelInfo).api : undefined,
		baseUrl: "baseUrl" in (model ?? {}) ? (model as SharedModelInfo).baseUrl : undefined,
	};
}

async function loadBenchmarkData(): Promise<BenchmarkData> {
	const localMetadata = await sessions.getAllMetadata();
	const localSessions = await Promise.all(
		localMetadata.map(async (metadata) => {
			const data = await sessions.loadSession(metadata.id) as SessionData | null;
			if (!data) return null;
			return {
				id: data.id,
				title: data.title,
				source: "local" as const,
				createdAt: data.createdAt,
				model: serializeModel(data.model),
				messages: data.messages,
			};
		}),
	);
	const shared: SessionSample[] = listCachedSharedSessions().map((session) => ({
		id: session.id,
		title: session.title,
		source: "shared" as const,
		createdAt: session.sharedAt,
		model: session.model,
		messages: session.messages,
	}));
	const [quizResults, questionChecks, learnerState] = await Promise.all([
		keatingStorage.getQuizResults(),
		keatingStorage.getQuestionChecks(),
		keatingStorage.getLearnerState(),
	]);
	return {
		samples: [
			...shared,
			...localSessions.filter((session): session is NonNullable<typeof session> => Boolean(session)),
		],
		quizRecords: [...quizResults, ...answeredCards(questionChecks)],
		feedbackEntries: learnerState?.feedbackHistory ?? [],
	};
}

function modelKey(model: SharedModelInfo) {
	return `${model.provider}:${model.id}`;
}

function remarksIn(sample: SessionSample): Remark[] {
	return sample.messages.flatMap((message, index): Remark[] => {
		const { role, timestamp } = message as { role?: string; timestamp?: unknown };
		if (role !== "user" && role !== "user-with-attachments") return [];
		const text = learnerWords(message as { content?: unknown });
		const inferred = inferBrowserLearnerTurnSignal(text, sample.title);
		return inferred ? [{ id: `${sample.id}:${index}`, sessionTitle: sample.title, source: sample.source, signal: inferred.signal, text,
			...(typeof timestamp === "number" ? { at: timestamp } : {}) }] : [];
	});
}

function aggregateSamples(samples: SessionSample[], quizRecords: QuizResultRecord[], feedbackEntries: FeedbackEntry[]): ModelAggregate[] {
	const aggregates = new Map<string, ModelAggregate>();
	const bySession = new Map<string, ModelAggregate>();
	for (const sample of samples) {
		const model = serializeModel(sample.model);
		const key = modelKey(model);
		const aggregate = aggregates.get(key) ?? {
			key, name: model.name ?? model.id, provider: model.provider,
			sessions: 0, sharedSessions: 0, localSessions: 0, turns: 0, tokens: 0, cost: 0, latestAt: sample.createdAt,
			checks: [], ratings: noReactions(), remarks: noReactions(),
		};
		aggregates.set(key, aggregate);
		bySession.set(sample.id, aggregate);
		aggregate.sessions += 1;
		aggregate.sharedSessions += sample.source === "shared" ? 1 : 0;
		aggregate.localSessions += sample.source === "local" ? 1 : 0;
		if (sample.createdAt.localeCompare(aggregate.latestAt) > 0) aggregate.latestAt = sample.createdAt;
		const usage = sessionUsage(sample.messages);
		aggregate.tokens += usage.totalTokens || usage.input + usage.output;
		aggregate.cost += usage.cost.total;
		aggregate.turns += sample.messages.filter((message) => {
			const role = (message as any).role;
			return role === "user" || role === "user-with-attachments";
		}).length;
		for (const remark of remarksIn(sample)) addReaction(aggregate.remarks, remark.signal, remark.at);
	}

	// A record belongs to the model that taught the session it was made in.
	// One without a session in the current view is left out, not given to somebody.
	for (const record of quizRecords) {
		const share = quizEvidenceScore(record);
		const aggregate = record.sessionId ? bySession.get(record.sessionId) : undefined;
		if (share !== undefined && aggregate) aggregate.checks.push({ share, at: record.createdAt });
	}
	for (const entry of feedbackEntries) {
		// Turn-analysis entries are the remarks already read from the transcript.
		if (entry.source === "turn-analysis" || !entry.sessionId) continue;
		const aggregate = bySession.get(entry.sessionId);
		if (aggregate) addReaction(aggregate.ratings, entry.signal, entry.createdAt);
	}
	return [...aggregates.values()];
}

function formatNumber(value: number) {
	return new Intl.NumberFormat().format(Math.round(value));
}

function formatCost(value: number) {
	return value > 0 ? `$${value.toFixed(value < 1 ? 4 : 2)}` : "$0";
}

function formatDate(iso: string) {
	return iso ? new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "No date";
}

function SourceTabs({ value, onChange }: { value: BenchmarkSource; onChange: (value: BenchmarkSource) => void }) {
	return <div className="bench-source"><span>Evidence from</span><Segmented label="Evidence from" size="sm" value={value} onChange={onChange}
		options={[{ value: "shared", label: "Shared" }, { value: "local", label: "Private" }, { value: "all", label: "Both" }]} /></div>;
}

type BenchRow = ModelAggregate & RankResult & {
	/** Average share right over the graded checks, 0 to 100. Null before the first. */
	right: number | null;
	interval: ScoreInterval;
	/** What the ranking reads: the average above and how many checks it rests on. */
	score: number;
	signals: number;
};

const reactionLabels: Record<FeedbackSignal, string> = { "thumbs-up": "helped", "thumbs-down": "did not help", confused: "confusing" };
const reactionText = (reactions: Reactions) => reactionCount(reactions) === 0 ? "None"
	: (Object.keys(reactionLabels) as FeedbackSignal[]).filter((signal) => reactions[signal] > 0)
		.map((signal) => `${formatNumber(reactions[signal])} ${reactionLabels[signal]}`).join(" · ");
const formatTime = (at: number | null) => at === null ? "" : formatDate(new Date(at).toISOString());

/** When the checks were handed in: one day, or the first and the last. */
function checkDates(checks: ModelAggregate["checks"]): string {
	if (!checks.length) return "";
	const times = checks.map((check) => check.at);
	const [first, last] = [formatTime(Math.min(...times)), formatTime(Math.max(...times))];
	return first === last ? first : `${first} to ${last}`;
}

function OutcomePlot({ row, leader }: { row: BenchRow; leader?: ScoreInterval }) {
	if (row.right === null) return <span className="bench-unknown">Unknown</span>;
	const value = Math.round(row.right);
	const rounded = (interval: ScoreInterval): [number, number] => [Math.round(interval.low), Math.round(interval.high)];
    return <div className="bench-interval" style={{"--score":value+"%"} as React.CSSProperties}>
      <IntervalPlot label={row.rank === null ? `${row.name}: ${value}% right. Too few graded checks for a range` : `${row.name}: ${value}% right, likely ${rounded(row.interval).join(" to ")}`} band={leader && rounded(leader)}
        data={[{label:row.name,value,range:row.rank === null ? undefined : rounded(row.interval)}]}/>
      <small className="bench-mobile">{row.checks.length} graded · {checkDates(row.checks)}</small>
    </div>;
}

function ModelRow({ row, leader, index, partner }: { partner?:string; row: BenchRow; leader?: ScoreInterval; index: number }) {
	const [expanded, setExpanded] = useState(false);
	const id = useId();
	const [visited, setVisited] = useState(false);
	const graded = row.checks.length ? `${formatNumber(row.checks.length)} graded` : "None graded";
	return <tbody className="bench-model" data-unranked={row.rank === null} style={{ "--bench-order": Math.min(index, 12) } as React.CSSProperties}>
		<tr onClick={event => { if (!(event.target as Element).closest("button,details,summary,a")) {setVisited(true); setExpanded(!expanded);} }}>
			<td className="bench-rank">{row.rank ?? "—"}{row.tiedWithRank !== null && <small>tied with {row.tiedWithRank}{row.tiedWithRank !== 1 && partner && ` · ${partner}`}</small>}</td>
			<th scope="row"><button type="button" className="bench-toggle" aria-expanded={expanded} aria-controls={id} onClick={() => { setVisited(true); setExpanded(!expanded); }}>
				<KeatingGlyph name={expanded ? "chev" : "chevr"} />{row.name}
			</button><small>{row.provider}</small></th>
			<td className="bench-desktop">{graded}<small>{checkDates(row.checks)}</small></td>
			<td className="bench-outcome"><OutcomePlot row={row} leader={leader} /></td>
			<td className="bench-desktop">{reactionText(row.ratings)}<small>{formatTime(row.ratings.latest)}</small></td>
			<td className="bench-desktop">{reactionText(row.remarks)}<small>{formatTime(row.remarks.latest)}</small></td>
			<td className="bench-status"><Chip>{row.rank === null ? "Not ranked" : "Ranked"}</Chip>{row.rank === null && <small>{row.signalsNeeded} more graded to rank</small>}</td>
		</tr>
		<tr className="bench-detail-row"><td colSpan={7}><div className="bench-reveal" id={id} aria-hidden={!expanded} data-open={expanded}><div>
			{(expanded || visited) && <div className="bench-detail">
				<div><Eyebrow muted>What was measured</Eyebrow><DefinitionList items={[
					{ term: "Answers right", detail: row.right === null ? "Unknown. Nothing was graded" : `${Math.round(row.right)}% on average, over ${graded}, ${checkDates(row.checks)}` },
					{ term: "Ratings", detail: reactionText(row.ratings) }, { term: "Remarks", detail: reactionText(row.remarks) },
					{ term: "Without help", detail: "Unknown. A quiz does not record what the learner looked up" },
					{ term: "Remembered later", detail: "Unknown. No answer here is known to come 12 hours after the lesson" },
					{ term: "Used elsewhere", detail: "Unknown. Nobody checks it" },
				]} /></div>
				<div><Eyebrow muted>Where it comes from</Eyebrow><DefinitionList items={[
					{ term: "Sessions", detail: formatNumber(row.sessions) + " · " + row.sharedSessions + " shared, " + row.localSessions + " private" },
					{ term: "Learner turns", detail: formatNumber(row.turns) }, { term: "Latest session", detail: formatDate(row.latestAt) },
					{ term: "Tokens", detail: formatNumber(row.tokens) }, { term: "Cost", detail: formatCost(row.cost) }, { term: "Model ID", detail: row.key },
				]} /></div></div>}
		</div></div></td></tr>
	</tbody>;
}

function RemarkBank({ remarks }: { remarks: Remark[] }) {
	const [signal, setSignal] = useState<FeedbackSignal | "all">("all");
	const [limit, setLimit] = useState(8);
	const present = (Object.keys(reactionLabels) as FeedbackSignal[]).filter((value) => remarks.some((remark) => remark.signal === value));
	const visible = signal === "all" ? remarks : remarks.filter((remark) => remark.signal === signal);
	return <Card as="section" className="bench-bank">
		<h2>Remarks read as reactions</h2><p>Sentences whose wording sounds like a reaction, such as “I’m lost”. The match can be wrong, so they are listed here and change no ranking.</p>
		<div role="group" aria-label="Filter remarks" className="bench-chips">
			{(["all", ...present] as const).map(value => <Chip as="button" key={value} selected={signal === value}
				onClick={() => { setSignal(value); setLimit(8); }}>{value === "all" ? "All" : reactionLabels[value]}</Chip>)}</div>
		{visible.slice(0, limit).map(item => <article key={item.source + ":" + item.id} className="bench-case">
			<div><Chip>{reactionLabels[item.signal]}</Chip></div>
			<div><h3>{item.sessionTitle}</h3><p>{item.text}</p></div>
			<small>{formatTime(item.at ?? null)}</small>
		</article>)}
		{!visible.length && <EmptyState heading="No remarks yet"/>}
		{visible.length > limit && <Button onClick={() => setLimit(limit + 8)}>Show more</Button>}
	</Card>;
}

function MethodologyExplainer() {
	return (
		<section className="bench-methodology">
			{([
				["What counts", "Quizzes and question cards whose answers were graded, in the sessions a model taught. Each one counts once, as the share of its answers that were right. Where a teacher judged a written answer, that verdict counts too."],
				["The range", `With ${CHECKS_TO_RANK} graded checks a model gets a 95% range around its average. Two models whose ranges overlap are shown as tied, because these records cannot separate them.`],
				["Ratings and remarks", "Ratings are what a learner pressed. Remarks are sentences whose wording was matched. Both are counted and shown, and neither changes the ranking."],
				["What this cannot show", "Whether a model taught well. Each model had other learners, topics and questions, and it wrote most of those questions itself. An easy quiz gives a high share."],
				["Not measured", "Whether an answer was given without help, whether it is remembered later, and whether it can be used in a new case."],
			] as const).map(([label, value]) => <div className="bench-definition-row" key={label}>
				<div className="bench-definition-label">{label}</div><div className="bench-definition-value">{value}</div>
			</div>)}
		</section>
	);
}

export function KeatingBenchContent({ samples, quizRecords, feedbackEntries }: BenchmarkData) {
	const posthog = usePostHog();
	const allowed = useMotionAllowed();
	const [source, setSource] = useState<BenchmarkSource>("shared");
	const shown = useMemo(() => source === "all" ? samples : samples.filter((sample) => sample.source === source), [samples, source]);
	// Only models with enough graded checks get a place; the rest are listed as collecting evidence.
	const rows = useMemo((): BenchRow[] => rankByEvidence(aggregateSamples(shown, quizRecords, feedbackEntries).map((row) => {
		const interval = meanInterval(row.checks.map((check) => check.share * 100), [0, 100]);
		return { ...row, interval, right: row.checks.length ? interval.mean : null, score: interval.mean, signals: row.checks.length };
	}), CHECKS_TO_RANK), [shown, quizRecords, feedbackEntries]);
	const rankingSummary = useMemo(() => describeRanking(rows, CHECKS_TO_RANK), [rows]);
	const remarks = useMemo(() => shown.flatMap(remarksIn), [shown]);
	const totals = useMemo(() => ({
		checks: rows.reduce((sum, row) => sum + row.checks.length, 0),
		ratings: rows.reduce((sum, row) => sum + reactionCount(row.ratings), 0),
		sessions: rows.reduce((sum, row) => sum + row.sessions, 0),
		ready: rows.filter((row) => row.rank !== null).length,
	}), [rows]);

	useEffect(() => {
		posthog?.capture("keatingbench_viewed", {
			source,
			models: rows.length,
			signals: totals.checks,
			sessions: totals.sessions,
		});
	}, [posthog, rows.length, source, totals.checks, totals.sessions]);

	const exportLeaderboard = () => {
		downloadTextFile("keatingbench-leaderboard.json", JSON.stringify({
			exportedAt: new Date().toISOString(),
			source,
			gradedChecksToRank: CHECKS_TO_RANK,
			rankingSummary,
			notes: {
				right: "Average share of answers right over the graded quizzes and question cards, 0 to 100. Null when nothing was graded.",
				interval: "95% range of that average. Models whose ranges overlap are reported as tied.",
				unknown: "Not recorded: whether answers were given without help, remembered later, or used in a new case.",
			},
			models: rows.map(({ signals: _signals, signalsNeeded: _needed, score: _score, interval, ...row }) => ({ ...row, interval: row.rank === null ? null : interval })),
		}, null, 2));
		posthog?.capture("keatingbench_exported", {
			source,
			models: rows.length,
			signals: totals.checks,
		});
	};

	return (
		<LearningShell current="benchmark" actions={<IconButton className="bench-export-mobile" glyph="export" label="Export results" onClick={exportLeaderboard} />} controls={<>
			<SourceTabs value={source} onChange={setSource} />
			<Button className="bench-export-desktop" size="sm" variant="ghost" glyph="export" onClick={exportLeaderboard}>Export results</Button>
		</>}>
			<main className="bench-main" data-motion={allowed}>
				<div className="bench-overview">
					<Card as="section" tone="hard" className="bench-verdict k-halftone">
						<Eyebrow>Ranking</Eyebrow>
						<h2 role="status"><span className="bench-desktop">{rankingSummary}</span><span className="bench-mobile">{rankingSummary.split(". ")[0].split(": ")[0].replace(/[.]?$/, ".")}</span></h2>
                        <p className="bench-mobile">{totals.ready >= 2 ? (rows[1].tiedWithRank === 1 ? "These records cannot separate the top two models." : "The ranges of the top two models do not overlap.") : totals.ready === 1 ? "Ranking needs a second model to compare." : `A model needs ${CHECKS_TO_RANK} graded checks to rank.`}</p>
						{totals.ready >= 2 && <p>In sessions with {rows[0].name}, {Math.round(rows[0].right ?? 0)}% of the graded answers were right; with {rows[1].name}, {Math.round(rows[1].right ?? 0)}%.
							{" "}{rows[1].tiedWithRank === 1 ? "Their ranges overlap." : "Their ranges do not overlap."}</p>}
						<div className="bench-chips">
							<Chip>{formatNumber(rows.length)} {rows.length === 1 ? "model" : "models"}</Chip><Chip>{formatNumber(totals.ready)} ranked</Chip>
							<Chip>{formatNumber(totals.checks)} graded {totals.checks === 1 ? "check" : "checks"}</Chip><Chip>{formatNumber(totals.ratings)} {totals.ratings === 1 ? "rating" : "ratings"}</Chip>
						</div>
						<small>{formatNumber(totals.sessions)} sessions · {formatNumber(samples.filter(sample => sample.source === "shared").length)} shared cached</small>
						<Note data-glyph-host glyph="alert"><span className="bench-mobile">Other learners, topics and questions give other scores.</span><span className="bench-desktop">Each model had other learners, topics and questions, so a gap may come from those. It does not show which model teaches better.</span></Note>
					</Card>
					<Card as="section" className="bench-threshold">
						<h2><Eyebrow muted>How much evidence a model needs</Eyebrow></h2>
						<p>A model is placed once {CHECKS_TO_RANK} quizzes or question cards from its sessions were graded. Fewer say too little, so it gets no range and no place.</p>
						<p>Ratings and remarks are counted beside it. They say how a reply was received, not what was learned.</p>
					</Card>
				</div>
				<Card as="section" className="bench-board" aria-label="Leaderboard">
					<table><caption className="bench-sr">Leaderboard, ordered by the average share of graded answers that were right.</caption>
						<thead><tr>{["Rank", "Model", "Graded"].map(label => <th key={label}>{label}</th>)}
							<th>Answers right, with a 95% range<span className="bench-axis"><i>0</i><i>50</i><i>100</i></span></th>
							<th>Ratings</th><th>Remarks</th><th>Status</th>
						</tr></thead>
						{rows.map((row, index) => <ModelRow key={row.key} row={row} index={index} partner={row.tiedWithRank ? rows[row.tiedWithRank-1]?.name : undefined} leader={rows[0]?.rank === 1 ? rows[0].interval : undefined} />)}
					</table>
					{!rows.length && <EmptyState heading="No benchmarkable sessions in this view."/>}
					<div className="bench-legend">
						<span><i className="bench-band-key" />The shaded band is the leader’s range. Ranked models that touch it are tied with the leader.</span>
					</div>
				</Card>
				<div className="bench-lower">
					<RemarkBank key={source} remarks={remarks} />
					<Card as="section" className="bench-guide">
						<h2>How to read this</h2>
						<p>This page counts what the saved sessions hold. It does not test the models.</p>
						<MethodologyExplainer />
					</Card>
				</div>
			</main>
		</LearningShell>
	);
}

export function KeatingBench() {
	useSeo({
		title: "KeatingBench | Model Learning Leaderboard",
		description: "What graded answers and ratings in shared sessions show about teaching models, and what they do not.",
		canonical: "https://keating.help/bench",
	});
	const [attempt, setAttempt] = useState(0);
	const [data, setData] = useState<BenchmarkData | null>(null);
	const [failure, setFailure] = useState<"startup" | "evidence" | null>(null);
	useEffect(() => {
		let active = true;
		async function load() {
			try {
				await getInitPromise();
			} catch {
				if (active) setFailure("startup");
				return;
			}
			if (!active) return;
			try {
				const result = await loadBenchmarkData();
				if (active) setData(result);
			} catch {
				if (active) setFailure("evidence");
			}
		}
		void load();
		return () => { active = false; };
	}, [attempt]);

	function retry() {
		// Storage initialization is cached for the lifetime of the app.
		if (failure === "startup") {
			window.location.reload();
			return;
		}
		setFailure(null);
		setAttempt(value => value + 1);
	}

	return <div className="bench-page">
		{data ? <KeatingBenchContent {...data} /> : <LearningShell current="benchmark">
			<main className="bench-state">{failure ? <>
				<p role="alert">Could not load benchmark evidence.</p>
				<Button onClick={retry}>Try again</Button>
			</> : <Loading size="page" label="Loading KeatingBench…"/>}</main>
		</LearningShell>}
	</div>;
}
