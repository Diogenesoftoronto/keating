/** Which accounts are people and which are programs, judged from the name, the account and, while reading git, the address. */

/** AI coding agents by the name shown for them. The pattern has to fit a whole name or account; many of these words are also people's names. */
const AGENTS: ReadonlyArray<readonly [name: string, pattern: RegExp, address?: RegExp]> = [
  ["Claude", /^(?:.*\(claude\)|claude(?:\[bot\]|[ -](?:code|ai|opus|sonnet|haiku|fable|mythos|\d).*)?)$/i, /@anthropic\.com$|^claude(?:-code)?@/],
  ["Codex", /^(?:openai[ -])?codex(?:\[bot\]|[ -](?:cli|agent|gpt|\d).*)?$|^chatgpt-codex-connector/i, /^(?:codex|noreply)@openai\.com$|^codex@/],
  ["GitHub Copilot", /^(?:github )?copilot(?:\[bot\]|[ -](?:swe|agent|autofix|chat|coding|ai).*)?$/i, /copilot(?:\[bot\])?@/],
  ["Cursor Agent", /^cursor(?:[ -]?agent|\[bot\])$|^cursoragent$/i, /@cursor\.(?:com|sh)$/],
  ["Devin AI", /^devin[ -]ai\b/i, /@(?:devin\.ai|cognition\.ai)$|devin-ai-integration/],
  ["Google Jules", /^google[ -](?:labs[ -])?jules/i, /google-labs-jules/],
  ["Gemini CLI", /^(?:google[ -])?gemini(?:[ -](?:cli|code|agent|pro|flash|\d).*|\[bot\])$/i, /^gemini-cli|gemini-code-assist/],
  ["Amp", /^amp(?:code)?(?:\[bot\])?$/i, /@ampcode\.com$/],
  ["Aider", /^aider(?: \(.*\))?$/i, /@aider\.chat$/],
  ["OpenHands", /^open-?hands(?:-agent|\[bot\])?$/i, /@all-hands\.dev$/],
  ["OpenCode", /^opencode(?:-agent)?(?:\[bot\])?$/i, /@opencode\.ai$/],
  ["Crush", /^💘 Crush$|^crush(?:\[bot\])$/iu, /@charm\.land$/],
  ["Windsurf", /^windsurf(?:[ -].*)?$/i], ["Roo Code", /^roo ?code(?:\[bot\])?$|^roomote/i], ["Kilo Code", /^kilo ?code(?:[ -].*)?$/i],
  ["Qwen Code", /^qwen[ -]?code(?:r)?\b/i], ["Factory Droid", /^factory[ -]?droid(?:\[bot\])?$/i], ["Sweep AI", /^sweep(?:-ai|-nightly)(?:\[bot\])?$/i],
  ["Zed Agent", /^zed[ -]agent$/i], ["Junie", /^junie(?:[ -]agent|\[bot\])$/i, /junie@jetbrains\.com$/], ["Goose", /^goose[ -]agent$/i], ["Cline", /^cline(?:\[bot\]|[ -]bot)$/i, /@cline\.bot$/],
];
/** A model's own name, with its number: "gpt-5.2-codex", "Gemini 3 Pro". */
const MODEL = /^(?:gpt|chatgpt|gemini|grok|llama|mistral|devstral|deepseek|qwen|kimi|glm|minimax|o[134])[ -]?v?\d[\w. -]*$/i;
/** A name such as "Review agent" or "QA delegate" belongs to a program that a person set to work. */
const SOME_AGENT = /^(?:.*[ -])?(?:ai|coding|review|swe|qa|build)[ -](?:agent|delegate|assistant)$|\((?:delegate|agent|ai)\)$/i;

/** The agent behind an address, while the address is at hand. */
export function agentAt(address: string): string | null {
  return AGENTS.find(([, , pattern]) => pattern?.test(address))?.[0] ?? null;
}

/** The agent a name or account stands for, or null. `since` is when it first shows up here: before 2025 a "Claude" was a person. */
export function agentNamed(name: string, handle: string | null, since: string | null): string | null {
  const found = AGENTS.find(([, pattern]) => pattern.test(name) || (handle !== null && pattern.test(handle)))?.[0] ?? null;
  if (found === "Claude" && /^claude$/i.test(name) && since !== null && since < "2025") return null;
  return found ?? (SOME_AGENT.test(name) || MODEL.test(name) ? name : null);
}

const BOT_NAMES = new RegExp(`^(?:${[
  "github", "github[ -]actions?", "web-flow", "actions-user", "dependabot(?:[ -]preview)?", "renovate(?:[ -].*)?", "greenkeeper(?:io)?", "imgbot(?:app)?", "fossabot", "snyk", "pyup",
  "travis(?:[ -]ci)?", "circle ?ci", "jenkins", "semantic-release", "mergify", "bors", "homu", "codecov(?:-io)?", "coveralls", "weblate", "hosted weblate", "crowdin", "allcontributors", "depfu", "whitesource.*",
  "deepsource.*", "restyled.*", "rustbot", "rust-(?:highfive|timer)", "k8s-(?:ci-robot|infra-.*)", "release-please", "autofix(?:-ci)?", "pre-commit(?:-ci)?", "readthedocs", "azure[ -]pipelines", "appveyor",
  "continuous integration", "ci", "automation", "automated", "root", "runner", "build", "buildbot", "nobody", "unknown", "user", "sourcery ai", "lgtm.*", "netlify", "vercel", "mintlify", "gitbook", "gitlocalize", "transifex", "copybara.*",
].join("|")})$`, "i");

/** Whether a name or account is an automated one that is not an AI agent, such as a dependency updater. */
export function isBot(name: string, handle: string | null): boolean {
  return [name, handle ?? ""].some((one) => /\[bot\]$/i.test(one) || /(?:^|[ _.-])(?:bot|robot)(?:$|[ _.-])/i.test(one) || BOT_NAMES.test(one));
}

/** Addresses that many people's machines share, which say nothing about who someone is. */
export function isSharedAddress(address: string): boolean {
  return !/^[^@\s]+@[^@\s]+$/.test(address) || /@(?:localhost|localhost\.localdomain|example\.(?:com|org|net)|email\.com|test\.com|domain\.com|company\.com|\(none\))$|@.*\.\(none\)$/.test(address)
    || /^(?:root|admin|user|you|your|me|git|github|ubuntu|vagrant|noreply|no-reply|email|name|test|build|ci|bot|actions?|nobody|unknown)@/.test(address);
}
