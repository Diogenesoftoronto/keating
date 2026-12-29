/** Who did what: joins the names and accounts of one repository into people, and keeps programs apart from them. */
import { shortHash } from "../hash.js";
import type { RepositoryHistory, StoryPerson } from "../story-types.js";
import { agentNamed, isBot } from "./accounts.js";
import { plainLine } from "./text.js";

/** One person, agent or bot, before their part in the story is known. */
export interface Someone extends Pick<StoryPerson, "id" | "name" | "handle" | "url" | "kind"> {
  /** Time of the first and the latest thing they did here. Not finite for someone who looks after the repository and does not show up in the record. */
  first: number;
  latest: number;
}

export interface People {
  /** The one behind a name, an account, or both; null when neither says anything. */
  find(name: string | null, handle?: string | null): Someone | null;
  /** Everyone in the record, each once, in the order they came. */
  all: ReadonlySet<Someone>;
}

/** What is the same about one name written in different ways. */
const nameKey = (name: string) => name.normalize("NFKC").toLowerCase().replace(/[.,'’"`]/g, "").replace(/[\s_]+/g, " ").trim();
const handleKey = (handle: string) => handle.replace(/^@/, "").toLowerCase();

/** The page of an account on its forge, when it has one. */
function pageOf(account: string, pages: RepositoryHistory["accounts"]): string | null {
  if (typeof pages === "string") return /^[\w.-]+$/.test(account) ? `${pages}${account}` : null;
  return pages && Object.hasOwn(pages, account) ? pages[account]! : null;
}

/** An account set up for the project itself, such as "Acme release" in the repository `acme`. */
function isProjectAccount(name: string, repository: string): boolean {
  const own = nameKey(repository.replace(/[-_.](?:js|py|rs|go|cli|core)$/i, ""));
  return own.length > 2 && nameKey(name).startsWith(`${own} `) && /\b(?:ci|qa|teams?|release|releases|build|builder|deploy|performance|automation|sync|admin|infra|voice|tests?|testing|maintenance|website|docs)\b/i.test(name);
}

/**
 * Join the names and accounts of a repository. Two of them are one person when
 * the record says so: the same account, or the same name with no second account
 * claiming it. Everything else stays apart.
 */
export function readPeople(history: RepositoryHistory, repository: string): People {
  const accountsOf = new Map<string, Set<string>>();
  const seen = new Map<string, { names: Map<string, number>; handle: string | null; first: number; latest: number }>();
  const accounts = new Set<string>();
  const pair = (name: string, handle: string | null) => {
    if (!handle) return;
    const key = nameKey(name);
    accounts.add(handleKey(handle));
    if (!key) return;
    const known = accountsOf.get(key);
    if (known) known.add(handleKey(handle)); else accountsOf.set(key, new Set([handleKey(handle)]));
  };
  for (const { author, handle } of history.commits) pair(author, handle);
  for (const { author, replies } of history.discussions) { if (author) accounts.add(handleKey(author)); for (const reply of replies ?? []) if (reply.author) accounts.add(handleKey(reply.author)); }
  for (const keeper of history.keepers ?? []) accounts.add(handleKey(keeper));

  /** The one key a name or account goes by here. */
  const keyOf = (name: string | null, handle: string | null): string | null => {
    if (handle) return `@${handleKey(handle)}`;
    const key = name ? nameKey(name) : "";
    if (!key) return null;
    const claimed = accountsOf.get(key);
    if (claimed?.size === 1) return `@${[...claimed][0]!}`;
    // Many people use the name of their account as their name. On some forges that is a web address, whose dots count.
    const account = [handleKey(name!), key].find((one) => accounts.has(one));
    return !claimed && account ? `@${account}` : key;
  };
  const meet = (name: string | null, handle: string | null, date: string) => {
    const key = keyOf(name, handle);
    const time = Date.parse(date);
    if (key === null || Number.isNaN(time)) return;
    const known = seen.get(key) ?? { names: new Map<string, number>(), handle: null, first: time, latest: time };
    if (name && time >= (known.names.get(name) ?? -Infinity)) known.names.set(name, time);
    known.handle ??= handle ? handle.replace(/^@/, "") : null;
    known.first = Math.min(known.first, time);
    known.latest = Math.max(known.latest, time);
    seen.set(key, known);
  };
  for (const { author, handle, coAuthors, appliedBy, date } of history.commits) {
    meet(author, handle, date);
    for (const name of coAuthors) meet(name, null, date);
    // An account is not what somebody calls themselves, and must not take the place of their name.
    if (appliedBy) { const isAccount = accounts.has(handleKey(appliedBy)); meet(isAccount ? null : appliedBy, isAccount ? appliedBy : null, date); }
  }
  for (const { author, openedAt, replies } of history.discussions) { meet(null, author, openedAt); for (const reply of replies ?? []) meet(null, reply.author, reply.date); }
  for (const { author, date } of history.releases) if (author) meet(author, accounts.has(handleKey(author)) ? author : null, date);
  for (const keeper of history.keepers ?? []) { const key = keyOf(null, keeper)!; if (!seen.has(key)) seen.set(key, { names: new Map(), handle: keeper, first: Infinity, latest: -Infinity }); }

  const people = new Map<string, Someone>();
  const ids = new Set<string>();
  /** Several names can lead to one agent. */
  const agents = new Map<string, Someone>();
  const idFor = (text: string): string => {
    const slug = text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
    const base = slug || `p-${shortHash(text)}`;
    let id = base;
    for (let count = 2; ids.has(id); count += 1) id = `${base}-${count}`;
    ids.add(id);
    return id;
  };
  for (const [key, { names, handle, first, latest }] of [...seen].sort((a, b) => a[1].first - b[1].first || (a[0] < b[0] ? -1 : 1))) {
    const account = handle ?? (key.startsWith("@") ? key.slice(1) : null);
    // The name someone uses now is their name, whatever they were called before.
    const name = plainLine([...names].sort((a, b) => b[1] - a[1])[0]?.[0] ?? account ?? "", 100) || account || "Someone";
    const agent = agentNamed(name, account, Number.isFinite(first) ? new Date(first).toISOString() : null);
    if (agent) {
      const known = agents.get(agent);
      if (known) { known.first = Math.min(known.first, first); known.latest = Math.max(known.latest, latest); people.set(key, known); continue; }
    }
    const kind = agent ? "agent" : isBot(name, account) || isProjectAccount(name, repository) ? "bot" : "person";
    const url = kind === "person" && account ? pageOf(account, history.accounts) : null;
    const someone: Someone = { id: idFor(account ?? name), name: agent ?? name, handle: agent ? null : account, url, kind, first, latest };
    if (agent) agents.set(agent, someone);
    people.set(key, someone);
  }
  return { all: new Set(people.values()), find: (name, handle = null) => { const key = keyOf(name, handle); return key === null ? null : people.get(key) ?? null; } };
}
