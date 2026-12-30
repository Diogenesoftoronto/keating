/** Reading commit messages and titles: what a change was for, what it closes, and whether it is routine. */
import type { StoryReasonKind } from "../story-types.js";
import type { RepoIdentity } from "../types.js";
import { plainLine } from "./text.js";

export interface ReadMessage {
  /** The first line as a title: no prefix, no number at the end, and a capital letter in front. */
  title: string;
  /** Everything after the first line. */
  body: string;
  /** What the words of the title say it was for; null when they do not tell. */
  kind: StoryReasonKind | null;
  /** The writer marked it as breaking what people had. */
  isBreaking: boolean;
  /** Nothing anyone would ask about: a version number, a merge, formatting, a dependency update, or a title that says nothing. */
  isRoutine: boolean;
  /** The part named in front of the title, as in `parser: accept tabs`. */
  scope: string | null;
  /** The pull request it was merged from. */
  pull: string | null;
  /** Numbers of the issues it says it settles. */
  closes: string[];
  /** Numbers it mentions otherwise. */
  mentions: string[];
  /** The commit, or the title of the change, that it takes back. */
  reverts: { sha: string | null; title: string | null } | null;
}

const TYPES: Readonly<Record<string, StoryReasonKind>> = {
  fix: "bug", bugfix: "bug", hotfix: "bug", feat: "need", feature: "need", perf: "speed", refactor: "simplify", refact: "simplify", cleanup: "simplify", docs: "docs", doc: "docs", readme: "docs", changelog: "docs",
  chore: "upkeep", build: "upkeep", ci: "upkeep", deps: "upkeep", dep: "upkeep", style: "upkeep", lint: "upkeep", fmt: "upkeep", format: "upkeep", release: "upkeep", test: "upkeep", tests: "upkeep", security: "security", sec: "security", revert: "undo",
};

const RELEASE = /^(?:(?:chore|build|release|docs?|ci|pkg|cargo|version)(?:\([^)]*\))?!?:\s*)?(?:(?:bump(?:ed|ing|s)?|prepare(?:s|d)?|start|begin|cut|tag|mark|update|set|release|releasing|publish|new|back to|post)\b[\s:]*(?:the |for |to |a |new |next |project |package |crate |minor |patch |major |dev(?:elopment)? |release |of |version |v(?=\d))*)?(?:(?:release|version|ver|v|dev|bump)[\s:]*)*[\w@/.-]*?[-@ ]?v?\d+\.\d+(?:\.(?:\d+|x))*(?:[-.+]?(?:alpha|beta|rc|dev|pre|post|canary|next|snapshot|final|b|a)[\w.-]*)?(?:\s+(?:release[d]?|version|final|development|\(#\d+\)))*[.!]?$/i;
const DEPENDENCY = /^(?:(?:build|chore|ci|deps?|fix|upgrade)\s*(?:\((?:[\w -]*deps?[\w -]*|[\w-]*actions?|npm|pip|cargo)\))?!?:\s*)?(?:⬆️?\s*)?(?:bump(?:s|ed)?|update|upgrade|pin|renovate|roll)\s+(?:[\w@/.-]+\s+(?:from|to|requirement)\b|(?:the\s+)?(?:all\s+|dev(?:elopment)?\s+|github[ -]actions\s+|npm\s+|non-major\s+|major\s+|minor\s+|patch\s+|project\s+)*(?:dependenc(?:y|ies)|deps|requirements|lock ?files?|packages|submodules?|actions|[\w-]+ group|crates)\b)|^(?:build|chore|fix|deps)\(deps(?:-dev)?\)|^deps(?:-dev)?:|^\[pre-commit\.ci\]|^update (?:dev |lock)?(?:dependencies|deps|requirements|lockfile|cargo\.lock|yarn\.lock|package-lock\.json)\b/i;
const MERGE = /^merge\b(?:(?: remote-tracking)? branch(?:es)?\b| pull request\b| remote\b| tag\b| commit\b| upstream\b| (?:origin|upstream|main|master|develop|trunk)\b| [\w./-]+ (?:into|to|from|in)\b|$|: )/i;
const STYLE = /^(?:(?:chore|style|fmt|lint|format|ci|refactor)(?:\([^)]*\))?:\s*)?(?:(?:run|apply|appl(?:y|ied)|use|fix(?:ed|es)?|ran|pass|make|please|satisfy|appease|silence|(?:switch|move|migrate|convert)(?:ed)? to|adopt)\s+)?(?:the\s+)?(?:some\s+|all\s+|more\s+)?(?:cargo\s*fmt|rustfmt|gofmt|go\s*fmt|black|prettier|eslint|ruff|clippy|flake8|isort|pylint|mypy|biome|clang-format|(?:neo|semi)?standard|oxlint|pyright|pre-commit|autopep8|yapf|pep ?8|lint(?:er|ing)?|format(?:ting|ter)?|whitespace|white space|trailing (?:white)?space|indent(?:ation|ing)?|style|typos?|spelling|grammar|nits?|oops|imports?|code style|line endings)\b(?:\s+(?:fix(?:es)?|errors?|warnings?|issues?|complaints?|lints?|suggestions?|changes?|happy|run|pass|check|everything|(?:all )?(?:the )?(?:code|codebase|files|sources?|tree|things)|in\s+[\w./-]+|on\s+[\w./-]+|and\s+\w+))*[.!]?$/i;
/** Titles that say nothing about the change, alone or strung together: "fix", "wip, more changes", "Update config.py". */
const EMPTY = (() => {
  const phrase = [
    "wip", "i", "ini", "init(?:ial)?(?: (?:commit|check-?in|import|version|release))?", "first(?: (?:commit|version))?", "up", "(?:more|minor|small|tiny|various|bug|quick|other|further|several|few|a few|little|some|misc|random|last|final|final final) ?(?:fix(?:es)?|changes?|updates?|tweaks?|edits?|improvements?|bugs?|refactor(?:ing)?|clean-?ups?|work|stuff|things)",
    "fix(?:ed|es|ing)?(?: (?:a |the |some |more |all )?(?:bugs?|it|this|that|things|stuff|issues?|errors?|build|ci|tests?|again|typos?|args|problems?|merge|conflicts?))?", "bug ?fix(?:es)?", "(?:update[sd]?|change[sd]?|edit(?:s|ed)?|create[sd]?|add(?:ed|s)?|modif(?:y|ied)|delete[sd]?)(?: (?:the )?(?:files?|code|readme|docs?|changelog|[\\w./-]+\\.\\w{1,6}))?(?: file)?",
    "misc", "minor", "small", "tmp", "temp", "test(?:s|ing)?", "clean-?(?:up)?", "clean up", "stuff", "more", "again", "oops", "save", "commit", "progress", "work", "done", "tweaks?", "improve(?:ments?|d)?", "checkpoint", "refactor(?:ing|ed)?", "polish", "final", "ok(?:ay)?", "sync", "maintain", "backend", "frontend", "address(?:ed|es)? (?:the )?(?:review|comments?|feedback|pr comments?|review comments?)", "(?:code )?review(?: comments?| feedback)?", "\\w[\\w./-]*\\.\\w{1,6}", "\\w", "\\d+", "[a-f0-9]{7,40}",
  ].join("|");
  // A phrase that was found is not taken apart again, so that "fix wip more fix wip more …" costs no more than its length.
  const found = (group: number) => `(?=((?:${phrase})(?!\\w)))\\${group}`;
  return new RegExp(`^${found(1)}(?:[\\s.,!;:&+/-]+(?:and\\s+)?${found(2)})*[\\s.!,:;-]*$|^\\W*$`, "i");
})();

/** What each kind of change is called in titles. The word that comes first decides, except for what `ABOUT` names. */
const KINDS: ReadonlyArray<readonly [StoryReasonKind, RegExp]> = [
  ["bug", /\b(?:fix(?:e[sd]|ing)?|bug\w*|crash\w*|regress\w*|broke(?:n)?|breakage|incorrect(?:ly)?|wrong(?:ly)?|leaks?|deadlock\w*|race condition|panic\w*|segfault\w*|failures?|corrupt\w*|correct(?:ly)?|repair\w*|hang(?:s|ing)?|infinite loop|off[- ]by[- ]one|null pointer|typeerror|keyerror|no longer (?:crash|fail|break|hang|lose)\w*|workaround|work around|prevent\w*|mend|causing)\b|\S(?<!\b(?:line|page|word|tie|section|paragraph))\s+(?:breaks?|fails?|does(?: not|n['’]t) work|is broken|not working)\b/i],
  ["speed", /\b(?:perf(?:ormance)?|speed ?up|speeds? up|faster|(?<!\/)slow(?:er|ness)?(?!\/)|optimi[sz]\w*|latency|throughput|memory (?:use|usage|footprint)|allocation\w*|quicker)\b/i],
  ["design", /\b(?:redesign\w*|rewr(?:ite|ote|itten)|re-?architect\w*|architecture|restructur\w*|reorgani[sz]\w*|overhaul\w*|split (?:\S+ )*(?:into|out)|replace\w* .+ (?:with|by)|switch\w* (?:to|from|over)|migrat\w+|port(?:ed|ing)? to|move\w* .+ (?:to|into|out)|introduce\w* (?:a |an |the )?\w*(?:abstraction|interface|protocol|layer|api)|decouple\w*|unif(?:y|ied|ies))\b/i],
  ["simplify", /\b(?:refactor\w*|simplif\w*|clean(?:ed|s)?[- ]?up|remov\w+|delet\w+|drop(?:s|ped|ping)?|extract\w*|renam\w+|dedup\w*|unused|dead code|consolidat\w*|tidy|inline)\b/i],
  ["upkeep", /\b(?:bump\w*|upgrade\w*|dependenc\w*|deps|lint\w*|ci|github actions?|travis|workflow|pre-commit|makefile|dockerfile|release process|tooling|formatting|pin(?:s|ned)?|minimum supported)\b/i],
  ["need", /^(?:add\w*|allow\w*|support\w*|implement\w*|introduc\w*|provid\w*|enabl\w*|creat\w*|expos\w*|new|accept\w*|make it possible|let|offer\w*|ship|include\w*)\b|\b(?:support(?:s|ed)? for|new feature|feature|option (?:to|for)|ability to)\b/i],
];
/** These settle the matter wherever they stand near the front: "Fix typo in the guide" mends no program. */
const ABOUT: ReadonlyArray<readonly [StoryReasonKind, RegExp]> = [
  ["undo", /^(?:revert|back(?:ed)? out|undo|take back|restore the (?:old|previous))\b/i],
  ["security", /\b(?:security|vulnerab\w*|cve-\d+|cves?|xss|csrf|ssrf|injection attack|(?:path|directory) traversal|sanitiz\w+|sanitis\w+|exploit\w*|denial[- ]of[- ]service|redos|prototype pollution|privilege escalation|leak\w* (?:credentials?|secrets?|tokens?))\b/i],
  ["docs", /^(?:[\w'’/-]+\s+){0,4}(?:docs?|docstrings?|jsdocs?|javadocs?|documentation|readme|changelog|typos?|(?:code )?comments?|tutorials?|faq|man ?pages?|spelling|wording|grammar|(?:usage|user) guide)\b/i],
  ["upkeep", /^(?:add|added|fix|fixed|fixes|update[sd]?|more|improve[sd]?|remove[sd]?|new|write|run|move|clean up|split|initial|extend|expand|correct|make|enable|disable|skip|ignore)?\s*(?:(?!and\b)[\w'’/-]+\s+){0,3}(?:unit |integration |regression |e2e |failing |flaky |missing )?(?:tests?|test suite|test cases?|testing|coverage|benchmarks?|ci|github actions?|build scripts?)\b(?! (?:client|runner|framework|mode))/i],
];

/** What a title says a change was for; null when its words do not tell. */
export function kindOfTitle(title: string): StoryReasonKind | null {
  const about = ABOUT.find(([, pattern]) => pattern.test(title));
  if (about) return about[0];
  let [best, first]: [StoryReasonKind | null, number] = [null, Infinity];
  for (const [kind, pattern] of KINDS) { const at = title.search(pattern); if (at >= 0 && at < first) [best, first] = [kind, at]; }
  return best;
}

/** What the labels of an issue or a pull request say it is; null when they do not. */
export function kindFromLabels(labels: readonly string[]): StoryReasonKind | null {
  const text = labels.join(" | ").toLowerCase();
  const found = ([["security", /security|vulnerab/], ["bug", /\bbug|regression|crash|defect|\bfix\b/], ["speed", /performance|\bperf\b|speed/], ["docs", /\bdocs?\b|documentation/], ["need", /feature|enhancement|proposal|improvement/], ["upkeep", /dependenc|\bci\b|\bbuild\b|chore|maintenance|tooling/], ["simplify", /refactor|cleanup|tech(?:nical)? debt/]] as const)
    .find(([, pattern]) => pattern.test(text));
  return found?.[0] ?? null;
}

/** The words that settle an issue on a forge. "The fallout from fixing #705" speaks of another change. */
const CLOSING = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\b:?((?:\s*(?:,|and|&)?\s*(?:(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?\s*)?(?:issues?\s*)?(?:https:\/\/[\w.-]+\/[\w.-]+\/[\w.-]+\/(?:-\/)?issues\/|gh-|#)\d+)+)/gi;
/** Words of thanks where a title was asked for. */
const NO_TITLE = /^\W*(?:thanks?|thank you|thx|cheers|credits?|(?:hi|hello|hey)\b)/i;
const NUMBER = /(?:^|[\s([,:&])(?:gh-|#|https:\/\/[\w.-]+\/[\w.-]+\/[\w.-]+\/(?:-\/)?(?:issues|pull|merge_requests)\/)(\d{1,7})\b/gi;

const unique = (items: readonly string[]) => [...new Set(items)];
/** On Radicle an issue or a patch has an id instead of a number, and is spoken of by its address. */
const BY_ID = /(\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\b:?\s*(?:issues?\s*)?)?https:\/\/[^\s<>()"'`]{1,300}\/(?:issues|patches)\/([0-9a-f]{40})\b/gi;

/** The link to a numbered issue or pull request, with the repository it belongs to. */
const NUMBERED = /https:\/\/([\w.-]+\/[\w.-]+\/[\w.-]+)\/(?:-\/)?(?:issues|pull|merge_requests)\/\d+/gi;

/** How links to a repository on its forge begin, without `https://`; null where that is not known. On Radicle nothing has a number, so a link to one leads elsewhere. */
export function homeOf({ kind, owner, name }: Pick<RepoIdentity, "kind" | "owner" | "name">): string | null {
  return kind === "radicle" ? "" : owner === null || (kind !== "github" && kind !== "tangled") ? null : `${kind === "github" ? "github.com" : "tangled.org"}/${owner}/${name}`;
}

/**
 * Numbers of the issues a text says it settles, and of those it only mentions.
 * Where they have ids instead, those. "Fixes https://github.com/other/project/issues/12"
 * does not mean issue 12 of the repository that `home` names.
 */
export function numbersIn(raw: string, home: string | null = null): { closes: string[]; mentions: string[] } {
  const text = home === null ? raw : raw.replace(NUMBERED, (link, place: string) => place.toLowerCase() === home.toLowerCase() ? link : "");
  const closes = unique([...text.matchAll(CLOSING)].flatMap(([, list]) => [...list!.matchAll(/(\d+)\b/g)].map(([, number]) => number!).filter((number, at, all) => all.indexOf(number) === at)).filter((number) => new RegExp(`(?:#|gh-|/)${number}\\b`, "i").test(text)));
  const named = [...text.matchAll(BY_ID)].map(([, closing, id]) => ({ isClosed: Boolean(closing), id: id!.toLowerCase() }));
  closes.push(...unique(named.flatMap(({ isClosed, id }) => isClosed ? [id] : [])));
  const mentions = unique([...[...text.matchAll(NUMBER)].map(([, number]) => number!), ...named.map(({ id }) => id)]).filter((number) => !closes.includes(number));
  return { closes: closes.slice(0, 20), mentions: mentions.slice(0, 40) };
}

/** `home` is the repository it was written in, as `homeOf` gives it. */
export function readMessage(message: string, home: string | null = null): ReadMessage {
  const lines = message.split("\n");
  let subject = plainLine(lines[0] ?? "", 400);
  let body = lines.slice(1).join("\n").trim();
  let pull: string | null = null;
  const merged = /^Merge pull request #(\d+) from \S+|^Merged in \S+ \(pull request #(\d+)\)|^Merge (?:PR|pull request) #(\d+)\b/i.exec(subject);
  const isMerge = MERGE.test(subject);
  if (merged) {
    pull = merged[1] ?? merged[2] ?? merged[3]!;
    // GitHub puts the title of the pull request on the first line after the merge.
    const [title = "", ...rest] = body.split("\n");
    if (title.trim() && !NO_TITLE.test(title)) { subject = plainLine(title, 400); body = rest.join("\n").trim(); }
    // Without one, the name of the branch is the only word on what it was about.
    else subject = plainLine((/ from [^/\s]+\/(\S+)/.exec(subject)?.[1] ?? "").replace(/^(?:fix(?:es)?|feat(?:ure)?|bug(?:fix)?|hotfix|chore|docs?|issue|patch)[/_-]?\d*$/i, "").replace(/[-_/]+/g, " ").trim(), 400);
  } else if (isMerge) {
    const request = /See merge request \S*!(\d+)/.exec(body);
    if (request) { pull = request[1]!; const [title = ""] = body.split("\n"); if (title.trim() && !/^See merge request/.test(title)) subject = plainLine(title, 400); }
  }
  const number = /\s*\((?:#|gh-|!)(\d+)\)\s*$/i.exec(subject);
  if (number) { pull ??= number[1]!; subject = subject.slice(0, number.index); }
  const whole = subject;
  const reverted = /^(?:(?:revert|undo)(?:\([^)]*\))?:\s*|Revert\s+["“]?)(.+?)["”]?$/i.exec(subject);
  const typed = /^([a-z]+)(?:\(([^)]{1,60})\))?(!)?:\s+(\S.*)$/i.exec(subject);
  const type = typed ? TYPES[typed[1]!.toLowerCase()] ?? null : null;
  /** `globset: add method`: the word in front names a part, not a kind of change. */
  const scoped = !typed || type ? null : typed[1]!;
  /** "chore: add Toit language support" gives people something new all the same. */
  const isGift = type === "upkeep" && /^chore$/i.test(typed![1]!) && kindOfTitle(typed![4]!) === "need";
  if (typed && (type || scoped)) subject = typed[4]!;
  else {
    const path = /^([\w./*-]{2,40}(?:,\s?[\w./*-]+){0,3}):\s+(\S.*)$/.exec(subject);
    if (path && !/^https?$/i.test(path[1]!)) subject = path[2]!;
  }
  const scope = typed?.[2] ?? scoped ?? /^([\w./-]{2,40}):\s/.exec(whole)?.[1] ?? null;
  subject = subject.replace(/^(?::[a-z_0-9]+:|\p{Extended_Pictographic}\uFE0F?)\s*/u, "").replace(/^\[[^\]]{1,20}\]\s*/, "");
  // "Fixed the order of middleware. Closes #345": the number is kept in `closes`.
  const bare = subject.slice(0, 400).replace(/[\s.,;–—-]*\(?\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?|refs?|see)\s+(?:gh-|#)\d+\)?[.\s]*$/i, "");
  if (bare.length >= 8) subject = bare;
  const { closes, mentions } = numbersIn(`${whole}\n${body}`, home);
  const sha = /\bThis reverts commit ([0-9a-f]{7,40})/i.exec(body)?.[1] ?? null;
  const reverts = reverted || sha ? { sha, title: reverted ? plainLine(reverted[1]!, 400) : null } : null;
  const isRelease = RELEASE.test(whole) || RELEASE.test(subject);
  return {
    title: capital(subject), body, scope, pull, closes, mentions, reverts,
    kind: reverts ? "undo" : isGift ? "need" : type === "simplify" || type === null ? kindOfTitle(subject) ?? type : type,
    isBreaking: Boolean(typed?.[3]) || /^BREAKING[ -]CHANGES?:/m.test(body),
    isRoutine: (isMerge && !pull) || isRelease || DEPENDENCY.test(whole) || STYLE.test(whole) || STYLE.test(subject) || EMPTY.test(subject),
  };
}

const capital = (text: string) => /^[a-z][a-z]*(?:[\s,]|$)/.test(text) ? text[0]!.toUpperCase() + text.slice(1) : text;

/** Where a title may end without losing its sense: before a dash, a colon, a bracket, or a clause that explains the rest. */
const CLEAN_END = /\s[-–—]+\s|[;:]\s|,\s(?:which|and|but|so)\s|\s(?:so (?:that|a|the|it|we)|such that|(?<!\b(?:such|so|say|sure|ensure|now|and|or) )that|because|in order to|when|while|instead of|rather than|as well as|after|before|since|to (?:avoid|prevent|fix|stop|allow|let|enable|make)|without)\s/g;

/**
 * A title short enough to stand on a time line. A long one is cut where a
 * clause ends, or else between two words, and then it shows that it was cut.
 */
export function shortTitle(title: string, max = 60): string {
  const whole = title.replace(/\s*\((?:#|gh-)\d+\)/gi, "").replace(/[.;:,\s]+$/, "").trim();
  if (whole.length <= max) return whole;
  // A remark in brackets is the first thing to go.
  const text = whole.replace(/\s*\([^()]*\)/g, "");
  if (text.length <= max && text.length >= max * 0.4) return text;
  const isPaired = (part: string) => (part.match(/`/g)?.length ?? 0) % 2 === 0;
  // A title that opens with a condition would be cut down to the condition.
  if (!/^(?:in order|when|if|while|because|since|as|after|before|to|for)\b/i.test(text)) {
    // The last "and" of a list ends nothing: "the download, privacy, and terms pages".
    const isList = (at: number, mark: string) => /^,\s(?:and|or)\b/.test(mark) && text.slice(0, at).includes(",");
    const end = [...text.slice(0, max + 1).matchAll(CLEAN_END)].filter(({ index, 0: mark }) => index >= Math.max(18, max * 0.4) && index <= max && !isList(index, mark) && isPaired(text.slice(0, index))).at(-1)?.index;
    if (end !== undefined) return text.slice(0, end).replace(/[\s,;:–—-]+$/, "");
  }
  const cut = text.slice(0, max - 1);
  const words = cut.slice(0, cut.lastIndexOf(" ") > max * 0.5 ? cut.lastIndexOf(" ") : undefined).replace(/(?:\s(?:a|an|the|of|to|in|on|for|and|or|with|by|at|from|is|are|be|its|their|as|that)|,)+$/i, "");
  return `${isPaired(words) ? words : words.slice(0, words.lastIndexOf("`"))}`.trimEnd() + "…";
}
