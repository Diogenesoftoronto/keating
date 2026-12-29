/** A small repository with a past, made up for the story's tests: what git would print for it, and the files it has now. */
import { buildCodebaseIndex, createMemorySource, parseGitLog, parseGitTags, type BuiltIndex, type RepositoryHistory } from "../../../shared/codebase/index.js";

export interface MadeCommit {
  sha: string;
  parents?: string[];
  author?: [name: string, address: string];
  committer?: [name: string, address: string];
  date: string;
  message: string;
  /** `added removed path`, or `added removed old => new` for a rename. */
  files?: string[];
}

export const sha = (seed: number) => seed.toString(16).padStart(4, "0").repeat(10);

/** What `git log -z --numstat` prints with the arguments the reader asks for. */
export function gitLog(commits: readonly MadeCommit[]): string {
  return commits.map(({ sha: id, parents = [], author = ["Ada Writer", "ada@example.com"], committer = author, date, message, files = [] }) => {
    const head = ["", "commit", id, parents.join(" "), ...author, date, ...committer, date, `${message}\n`].join("\0");
    const changes = files.map((line, at) => {
      const [added, removed, ...rest] = line.split(" ");
      const [from, to] = rest.join(" ").split(" => ");
      return `${at ? "" : "\n"}${added}\t${removed}\t${to ? `\0${from}\0${to}` : from}\0`;
    });
    return `${head}\0${changes.join("")}`;
  }).join("");
}

const ADA: [string, string] = ["Ada Writer", "ada@example.com"];
const BO: [string, string] = ["Bo Fixer", "1234+bofix@users.noreply.github.com"];

/** Newest first, as git lists them. */
export const COMMITS: readonly MadeCommit[] = [
  { sha: sha(14), parents: [sha(13)], date: "2025-05-20T10:00:00Z", message: "Bump actions/checkout from 3 to 4", author: ["dependabot[bot]", "49699333+dependabot[bot]@users.noreply.github.com"], files: ["1 1 .github/workflows/ci.yml"] },
  { sha: sha(13), parents: [sha(12)], date: "2025-05-02T10:00:00Z", message: "Read queues in batches\n\nReading one job at a time meant a round trip for each, and a busy queue spent\nmost of its time waiting. Fetching fifty at once makes a full queue eight times\nfaster.\n\nWe considered a second connection, but it would have doubled the load on small servers.\n\nCo-authored-by: Claude <noreply@anthropic.com>", files: ["60 20 src/queue/store.ts", "30 0 test/store.test.ts"] },
  { sha: sha(12), parents: [sha(11)], date: "2024-03-10T10:00:00Z", message: "Release 2.0", files: ["12 1 CHANGELOG.md"] },
  { sha: sha(11), parents: [sha(8), sha(10)], date: "2024-03-01T10:00:00Z", message: "Merge pull request #21 from bofix/keep-order\n\nKeep jobs in order when a worker dies", committer: ADA },
  { sha: sha(10), parents: [sha(9)], date: "2024-02-28T10:00:00Z", message: "Add a test for lost jobs", author: BO, files: ["25 0 test/store.test.ts"] },
  { sha: sha(9), parents: [sha(8)], date: "2024-02-27T10:00:00Z", message: "Put unfinished jobs back at the front\n\nJobs were lost when a worker crashed, because they were removed from the queue\nbefore they had finished. They now stay until the worker says so.\n\nFixes #17", author: BO, files: ["80 40 src/queue/store.ts"] },
  { sha: sha(8), parents: [sha(7)], date: "2023-11-05T10:00:00Z", message: "Revert \"Cache every reply\"\n\nThis reverts commit " + sha(6) + ".\n\nThe cache was never emptied, so a server ran out of memory after a day.", files: ["5 90 src/server.ts"] },
  { sha: sha(7), parents: [sha(6)], date: "2023-10-20T10:00:00Z", message: "prettier", files: ["4 4 src/server.ts"] },
  { sha: sha(6), parents: [sha(5)], date: "2023-10-01T10:00:00Z", message: "Cache every reply\n\nThe same question is asked again and again, so keeping the reply saves work.", files: ["90 5 src/server.ts"] },
  { sha: sha(5), parents: [sha(4)], date: "2023-06-01T10:00:00Z", message: "Move the queue into its own folder", files: ["2 2 src/queue.ts => src/queue/store.ts"] },
  { sha: sha(4), parents: [sha(3)], date: "2023-04-01T10:00:00Z", message: "Accept jobs over HTTP\n\nShops wanted to add jobs from other languages, and could not do that through a TypeScript function.", files: ["120 0 src/server.ts", "15 0 README.md"] },
  { sha: sha(3), parents: [sha(2)], date: "2023-02-10T10:00:00Z", message: "fix", files: ["3 1 src/queue.ts"] },
  { sha: sha(2), parents: [sha(1)], date: "2023-01-20T10:00:00Z", message: "Add a queue\n\nThe shop sends its mail while the customer waits. A queue lets the reply go out first.", files: ["150 0 src/queue.ts", "0 0 old/notes.bin"] },
  { sha: sha(1), date: "2023-01-10T10:00:00Z", message: "Initial commit", files: ["10 0 README.md"] },
];

const code = (name: string, lines: number) => `/** ${name} */\n${Array.from({ length: lines }, (_, at) => `export function ${name.toLowerCase()}${at}(jobs: string[]) { return jobs.slice(${at}); }`).join("\n")}\n`;

export const FILES: Readonly<Record<string, string>> = {
  "README.md": "# Postbox\n\nPostbox is a small job queue for web shops. It exists because sending mail while a customer waits makes every order slow.\n\n## Install\n\nRun `npm install postbox`.\n",
  "CHANGELOG.md": "# Changelog\n\n## Unreleased\n\n- A page that shows waiting jobs\n\n## 2.0 - 2024-03-10\n\nThis version is about not losing work.\n\n### Breaking changes\n\n- Jobs stay in the queue until a worker says they are done, so that a crash cannot lose them (#21)\n\n## 1.0 - 2023-04-02\n\n- Jobs can be added over HTTP\n",
  "package.json": JSON.stringify({ name: "postbox", version: "2.0.0", main: "src/server.ts" }),
  "src/server.ts": `import { queue0 } from "./queue/store";\n${code("Server", 40)}export const first = queue0;\n`,
  "src/queue/store.ts": code("Queue", 160),
  "test/store.test.ts": `import { queue0 } from "../src/queue/store";\n${code("Check", 40)}export const tested = queue0;\n`,
  ".github/workflows/ci.yml": "name: ci\non: push\n",
};

export const TAGS = ["2.0", "2024-03-10T10:05:00+00:00", "", "Release 2.0\n", "\nv1.0", "2023-04-02T10:00:00+00:00", "Ada Writer", "The first version other people can use.\n", ""].join("\0");

export const index = (files: Readonly<Record<string, string>> = FILES): Promise<BuiltIndex> => buildCodebaseIndex(createMemorySource({ name: "postbox", files, sha: sha(14), committedAt: "2025-05-20T10:00:00Z" }));

export const history = (commits: readonly MadeCommit[] = COMMITS): RepositoryHistory => ({
  commits: parseGitLog(gitLog(commits), { commitUrl: (id) => `https://github.com/acme/postbox/commit/${id}` }), complete: true, discussions: [], releases: parseGitTags(TAGS), sessions: [], readAt: "2025-05-21T00:00:00.000Z", gaps: [], accounts: "https://github.com/",
});
