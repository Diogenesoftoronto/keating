import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { emptyEvolutionState } from "../shared/evolution/loop.js";
import { standInPi } from "./stand-in-pi.js";
import { configPath } from "../src/core/config.js";
import { stripLearnerContext } from "../src/core/learner-context.js";
import { recordQuizResult, updateLearnerState } from "../src/core/learner-state.js";
import { currentPolicyPath, learnerStatePath } from "../src/core/paths.js";
import { ensureProjectScaffold } from "../src/core/project.js";
import { FileEvolutionStore } from "../src/core/teaching-evolution-store.js";
import { teachingBasePrompt } from "../src/core/teaching-evolution.js";
import hyperteacher, { createKeatingHeaderComponent } from "../src/pi/hyper-teacher/index.js";
import { registerKeatingTools, setActiveCtx } from "../src/pi/hyper-teacher/tools/index.js";

const ANSI_RE = /\x1b\[[0-9;]*[a-zA-Z]/g;

interface RegisteredCommand {
  description: string;
  handler: (args: string | string[], ctx: any) => Promise<void>;
}

interface RegisteredTool {
  name: string;
  execute: (toolCallId: string, params: any) => Promise<any>;
}

function createMockPi() {
  const commands = new Map<string, RegisteredCommand>();
  const events = new Map<string, (event: any, ctx: any) => Promise<void>>();
  const tools = new Map<string, RegisteredTool>();

  return {
    commands,
    events,
    tools,
    registerCommand(name: string, cmd: RegisteredCommand) {
      commands.set(name, cmd);
    },
    registerTool(tool: RegisteredTool) {
      tools.set(tool.name, tool);
    },
    on(event: string, handler: (event: any, ctx: any) => Promise<void>) {
      events.set(event, handler);
    }
  };
}

function createMockCtx(cwd: string, dialogs: {
  select?: Array<string | ((title: string, options: string[]) => string | undefined)>;
  input?: string[];
  confirm?: boolean[];
} = {}) {
  const notifications: Array<{ message: string; level: string }> = [];
  let editorText = "";
  let headerSet = false;
  const widgetKeys = new Set<string>();
  const selectResponses = [...(dialogs.select ?? [])];
  const inputResponses = [...(dialogs.input ?? [])];
  const confirmResponses = [...(dialogs.confirm ?? [])];

  return {
    cwd,
    notifications,
    get editorText() {
      return editorText;
    },
    get widgetKeys() {
      return widgetKeys;
    },
    get headerSet() {
      return headerSet;
    },
    ui: {
      notify(message: string, level: string) {
        notifications.push({ message, level });
      },
      setEditorText(text: string) {
        editorText = text;
      },
      setHeader(content: any) {
        headerSet = Boolean(content);
      },
      setWidget(key: string, content: any, _options?: any) {
        if (content === undefined) {
          widgetKeys.delete(key);
        } else {
          widgetKeys.add(key);
        }
      },
      async select(title: string, options: string[]) {
        const response = selectResponses.shift();
        if (typeof response === "function") return response(title, options);
        return response ?? options[0] ?? "";
      },
      async input(_title: string, placeholder?: string) {
        return inputResponses.shift() ?? placeholder ?? "";
      },
      async confirm(_title: string, _message: string) {
        return confirmResponses.shift() ?? true;
      }
    }
  };
}

async function setup() {
  const cwd = await mkdtemp(join(tmpdir(), "keating-ext-"));
  await ensureProjectScaffold(cwd);
  const pi = createMockPi();
  hyperteacher(pi);
  const ctx = createMockCtx(cwd);
  return { cwd, pi, ctx };
}

test("/plan with string arg produces notification", async () => {
  const { pi, ctx } = await setup();
  await pi.commands.get("plan")!.handler("derivative" as any, ctx);
  assert.ok(ctx.notifications.some((n) => n.message.includes("derivative")));
  assert.ok(ctx.editorText.length > 0);
});

test("registers the canonical terminal UI action receiver", async () => {
  const { pi } = await setup();
  assert.ok(pi.commands.has("keating-ui-action-v1"));
});

test("does not register the removed question tool", async () => {
  const pi = createMockPi();
  registerKeatingTools(pi);
  assert.equal(pi.tools.has("ask_user_question"), false);
});

test("/plan with array arg joins words", async () => {
  const { pi, ctx } = await setup();
  await pi.commands.get("plan")!.handler(["bayes", "rule"], ctx);
  assert.ok(ctx.notifications.some((n) => n.message.includes("bayes")));
});

test("/plan with empty string shows usage", async () => {
  const { pi, ctx } = await setup();
  await pi.commands.get("plan")!.handler("" as any, ctx);
  assert.ok(ctx.notifications[0].message.includes("Usage"));
});

test("/plan with empty array shows usage", async () => {
  const { pi, ctx } = await setup();
  await pi.commands.get("plan")!.handler([], ctx);
  assert.ok(ctx.notifications[0].message.includes("Usage"));
});

test("/map with string arg produces map", async () => {
  const { pi, ctx } = await setup();
  await pi.commands.get("map")!.handler("derivative" as any, ctx);
  assert.ok(ctx.notifications.some((n) => n.message.includes("Generated")));
});

test("/animate with string arg produces animation", { timeout: 30_000 }, async () => {
  const { pi, ctx } = await setup();
  const model = await standInPi(ctx.cwd, [{ to: "Hyperframes animation developer", say: "<!doctype html><title>Entropy</title>" }]);
  try {
    await pi.commands.get("animate")!.handler("entropy" as any, ctx);
    assert.ok(ctx.notifications.some((n) => n.message.includes("Generated")));
    assert.equal((await model.prompts()).length, 1);
  } finally { model.restore(); }
});

test("/verify with string arg produces checklist", { timeout: 30_000 }, async () => {
  const { pi, ctx } = await setup();
  const model = await standInPi(ctx.cwd, [
    { to: "generate 3 specific, granular questions", say: "Is it a limit of slopes?" },
    { to: "Answer this factual question", say: "Yes." },
    { to: "Original Claim:", say: JSON.stringify({ status: "confirmed", reasoning: "The answer agrees.", correction: null, confidence: 0.9 }) },
  ]);
  try {
    await pi.commands.get("verify")!.handler("derivative" as any, ctx);
    assert.ok(ctx.notifications.some((n) => n.message.includes("checklist")));
    assert.ok((await model.prompts()).some((prompt) => prompt.includes("Is it a limit of slopes?")));
  } finally { model.restore(); }
});

test("/verify with empty arg shows usage", async () => {
  const { pi, ctx } = await setup();
  await pi.commands.get("verify")!.handler("" as any, ctx);
  assert.ok(ctx.notifications[0].message.includes("Usage"));
});

test("/feedback records signal", async () => {
  const { pi, ctx } = await setup();
  await pi.commands.get("feedback")!.handler("up derivative" as any, ctx);
  assert.ok(ctx.notifications.some((n) => n.message.includes("thumbs-up")));
});

test("/feedback with invalid signal shows usage", async () => {
  const { pi, ctx } = await setup();
  await pi.commands.get("feedback")!.handler("" as any, ctx);
  assert.ok(ctx.notifications[0].message.includes("Usage"));
});

test("/learner-state, /timeline and /due show what they found and leave the learner's message alone", async () => {
  const { pi, ctx } = await setup();
  await pi.commands.get("feedback")!.handler("confused derivative" as any, ctx);
  ctx.notifications.length = 0;
  for (const name of ["learner-state", "timeline", "due"]) await pi.commands.get(name)!.handler("" as any, ctx);
  const [record, timeline, due] = ctx.notifications.map(({ message }) => message);
  assert.match(record!, /1 confusing[\s\S]*Not on record/);
  assert.match(timeline!, /Derivative[\s\S]*Saved to /);
  assert.match(due!, /# Due Topics/);
  assert.equal(ctx.editorText, "");
});

test("/bench with empty args runs suite", async () => {
  const { pi, ctx } = await setup();
  await pi.commands.get("bench")!.handler("" as any, ctx);
  assert.ok(ctx.notifications.some((n) => n.message.includes("Benchmark score")));
});

test("/improve accept and reject decide the named proposal instead of writing another", async () => {
  const { pi, ctx } = await setup();
  const improve = async (args: string) => {
    ctx.notifications.length = 0;
    await pi.commands.get("improve")!.handler(args, ctx);
    return ctx.notifications.map((n) => n.message).join("\n");
  };
  await updateLearnerState(learnerStatePath(ctx.cwd), (state) => recordQuizResult(state, "derivative", 1, 5));
  const first = (await improve("")).match(/improve-\S+/)![0];
  const second = (await improve("")).match(/improve-\S+/)![0];
  assert.equal(await improve(`accept ${first}`), `Accepted ${first}.`);
  assert.equal(await improve(`reject ${second}`), `Rejected ${second}. Its files had not changed.`);
  assert.match(await improve("accept"), /Usage: \/improve accept/);
  await improve("history");
  assert.match(ctx.editorText, /Proposals: 2 \(0 pending, 1 accepted, 1 rejected\)/);
});

test("/evolve and the evolve tool name the saved proposals and claim no change of policy", async () => {
  const { pi, ctx } = await setup();
  await updateLearnerState(learnerStatePath(ctx.cwd), (state) => {
    for (let index = 0; index < 5; index += 1) recordQuizResult(state, "derivative", 3, 5);
  });
  const policy = await readFile(currentPolicyPath(ctx.cwd), "utf8");
  await pi.commands.get("evolve")!.handler("derivative", ctx);
  const told = ctx.notifications.map((n) => n.message).join("\n");
  assert.match(told, /active policy is unchanged/);
  assert.match(told, /outputs\/evolution\/derivative\.proposals\.json/);
  assert.doesNotMatch(told, /evolved|current-policy/);

  registerKeatingTools(pi);
  setActiveCtx(ctx);
  try {
    const result = await pi.tools.get("evolve")!.execute("evolve", { topic: "derivative" });
    assert.match(result.content[0].text, /Proposals: \S*outputs\/evolution\/derivative\.proposals\.json/);
  } finally { setActiveCtx(null); }
  assert.equal(await readFile(currentPolicyPath(ctx.cwd), "utf8"), policy);
});

test("/policy shows current policy", async () => {
  const { pi, ctx } = await setup();
  await pi.commands.get("policy")!.handler("" as any, ctx);
  assert.ok(ctx.editorText.includes("Policy:"));
});

test("/speech shows disabled status by default", async () => {
  const { pi, ctx } = await setup();
  await pi.commands.get("speech")!.handler("" as any, ctx);
  assert.ok(ctx.editorText.includes("speech=disabled"));
  assert.ok(ctx.notifications.some((n) => n.message.includes("Speech is disabled")));
});

test("/setup writes config from TUI dialogs and queues provider login when credentials are missing", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "keating-ext-setup-"));
  await ensureProjectScaffold(cwd);
  const pi = createMockPi();
  hyperteacher(pi);
  const ctx = createMockCtx(cwd, {
    select: [
      (_title, options) => options.find((option) => option.includes("Custom (custom)")),
      (_title, options) => options.find((option) => option.includes("Custom (custom)")),
      (_title, options) => options.find((option) => option.includes("Low (low)")),
      (_title, options) => options.find((option) => option.includes("Embedded only"))
    ],
    input: ["test-provider", "test-model"],
    confirm: [true]
  });

  await pi.commands.get("setup")!.handler("" as any, ctx);
  const saved = JSON.parse(await readFile(configPath(cwd), "utf8"));

  assert.equal(saved.pi.defaultProvider, "test-provider");
  assert.equal(saved.pi.defaultModel, "test-model");
  assert.equal(saved.pi.defaultThinking, "low");
  assert.equal(saved.pi.runtimePreference, "embedded-only");
  assert.equal(ctx.editorText, "/login test-provider");
  assert.ok(ctx.notifications.some((n) => n.message.includes("/login test-provider")));
});

test("/packages adds, lists, recommends, and removes package sources", async () => {
  const { cwd, pi, ctx } = await setup();
  const command = pi.commands.get("packages")!;

  await command.handler("add npm:pi-subagents" as any, ctx);
  let saved = JSON.parse(await readFile(configPath(cwd), "utf8"));
  assert.deepEqual(saved.pi.packages, ["npm:pi-subagents"]);
  assert.ok(ctx.notifications.some((n) => n.message.includes("Added npm:pi-subagents")));

  await command.handler("list" as any, ctx);
  assert.ok(ctx.editorText.includes("npm:pi-subagents"));

  await command.handler("recommended" as any, ctx);
  assert.ok(ctx.editorText.includes("npm:pi-subagents"));
  assert.ok(ctx.editorText.includes("npm:pi-web-access"));

  await command.handler("remove npm:pi-subagents" as any, ctx);
  saved = JSON.parse(await readFile(configPath(cwd), "utf8"));
  assert.deepEqual(saved.pi.packages, []);
});

test("/trace with empty args works", async () => {
  const { pi, ctx } = await setup();
  await pi.commands.get("trace")!.handler("" as any, ctx);
  assert.ok(ctx.notifications.length > 0);
});

test("session_start event fires notification", async () => {
  const { pi, ctx } = await setup();
  await pi.events.get("session_start")!({}, ctx);
  assert.equal(ctx.notifications.some((n) => n.message.includes("Keating loaded")), false);
  assert.ok(ctx.headerSet, "setHeader should be called for the startup card");
  assert.equal(ctx.widgetKeys.size, 0, "startup card should not occupy persistent widgets");
  assert.equal(pi.tools.has("keating_voice"), false);
});

test("teaching that cannot be verified leaves the session its tools, its memory and the standard teaching", async () => {
  const gone = { revisionId: `sha256:${"a".repeat(64)}`, experimentId: "00000000-0000-4000-8000-000000000001" };
  const base = await teachingBasePrompt();
  for (const saved of ["project", "session"] as const) {
    const { cwd, pi, ctx } = await setup();
    if (saved === "project") {
      await new FileEvolutionStore(cwd).writeState({
        ...emptyEvolutionState(), active: { ...gone, generation: 1, activatedAt: "2026-01-01T00:00:00.000Z" },
      });
    }
    const branch = saved === "session" ? [{ type: "custom", customType: "keating-teaching-revision", data: gone }] : [];
    const session = { ...ctx, sessionManager: { getSessionId: () => "session-1", getBranch: () => branch } };
    await pi.events.get("session_start")!({}, session);
    assert.ok(pi.tools.has("quiz"), `${saved}: the tutor keeps its tools`);
    assert.ok(ctx.notifications.some((n) => n.message.includes("standard teaching")), `${saved}: the learner is told`);
    const turn = await pi.events.get("before_agent_start")!({ systemPrompt: base, prompt: "Hello" }, session) as unknown as { systemPrompt: string };
    assert.equal(stripLearnerContext(turn.systemPrompt).trim(), base.trim());
    assert.ok(turn.systemPrompt.includes("<keating-learner-context>"));
  }
});

test("session_start surfaces missing credentials inside the TUI when shell preflight detected them", async () => {
  const { pi, ctx } = await setup();
  const previous = process.env.KEATING_AUTH_MISSING_PROVIDER;
  process.env.KEATING_AUTH_MISSING_PROVIDER = "google";
  try {
    await pi.events.get("session_start")!({}, ctx);
  } finally {
    if (previous === undefined) delete process.env.KEATING_AUTH_MISSING_PROVIDER;
    else process.env.KEATING_AUTH_MISSING_PROVIDER = previous;
  }

  assert.ok(ctx.notifications.some((n) => n.message.includes("/login google")));
  assert.ok(ctx.notifications.some((n) => n.message.includes("/setup")));
});

test("startup header clamps ANSI-colored rows to terminal width", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "keating-ext-width-"));
  const pi = {
    getAllTools: () => [],
  };
  const ctx = {
    cwd,
    model: "provider/model-with-an-intentionally-long-name-that-needs-wrapping",
    sessionManager: {
      getSessionName: () => "session-with-an-intentionally-long-name-that-needs-wrapping",
      getBranch: () => [
        {
          type: "message",
          message: {
            role: "assistant",
            content: "This is a long recent teaching activity summary that should never push the rendered header past the terminal width."
          }
        }
      ]
    }
  };
  const theme = {
    fg: (_name: string, text: string) => `\x1b[36m${text}\x1b[0m`,
    bold: (text: string) => `\x1b[1m${text}\x1b[22m`,
  };

  const component = createKeatingHeaderComponent(pi, ctx)(null, theme);
  const lines = component.render(111);

  for (const line of lines) {
    assert.ok(line.replace(ANSI_RE, "").length <= 111, line);
  }
});

test("session_start debug console summary fires notification", async () => {
  const { cwd, pi, ctx } = await setup();
  await writeFile(
    configPath(cwd),
    JSON.stringify({
      debug: {
        consoleSummary: true
      }
    }),
    "utf8"
  );
  await pi.events.get("session_start")!({}, ctx);
  assert.ok(ctx.notifications.some((n) => n.message.includes("Keating loaded")));
});

test("session_start registers voice tool when speech is enabled", async () => {
  const { cwd, pi, ctx } = await setup();
  await writeFile(
    configPath(cwd),
    JSON.stringify({
      speech: {
        enabled: true,
        defaultVoice: "coach",
        fastModel: "fast-voice",
        steeringModel: "standard-verifier"
      }
    }),
    "utf8"
  );

  await pi.events.get("session_start")!({}, ctx);
  const tool = pi.tools.get("keating_voice");
  assert.ok(tool, "speech-enabled sessions should register keating_voice");

  const result = await tool.execute("tool-1", {
    text: "What is your next guess?",
    tags: ["question", "verify"],
    affect: "curious"
  });

  assert.equal(result.content[0].text, "[voice voice=coach tags=question,verify pace=normal affect=curious] What is your next guess?");
  assert.equal(result.details.fastModel, "fast-voice");
  assert.equal(result.details.steeringModel, "standard-verifier");
});
