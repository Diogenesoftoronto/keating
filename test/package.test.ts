import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";

import { configPath } from "../src/core/config.js";
import { detectAiRuntime, launchShell } from "../src/runtime/pi.js";

const ROOT_VERSION = JSON.parse(readFileSync("package.json", "utf8")).version as string;

test("all package manifests share the same version", () => {
  const webPkg = JSON.parse(readFileSync("web/package.json", "utf8"));
  const runtimePkg = JSON.parse(readFileSync("packages/browser-agent-runtime/package.json", "utf8"));
  expect(webPkg.version).toBe(ROOT_VERSION);
  expect(runtimePkg.version).toBe(ROOT_VERSION);
});

test("source files that embed the version are in sync with package.json", () => {
  const checks: Array<{ path: string; pattern: RegExp; label: string }> = [
    {
      path: "src/core/version.ts",
      pattern: new RegExp(`return "${ROOT_VERSION}";`),
      label: "version.ts fallback",
    },
    {
      path: "bin/keating.js",
      pattern: new RegExp(`KEATING_VERSION = "${ROOT_VERSION}";`),
      label: "keating.js fallback",
    },
    {
      path: "web/index.html",
      pattern: new RegExp(`"softwareVersion": "${ROOT_VERSION}"`),
      label: "schema.org softwareVersion",
    },
    {
      path: "web/src/components/ChatIntro.tsx",
      pattern: new RegExp(`INIT SEQUENCE v${ROOT_VERSION}`),
      label: "ChatIntro terminal banner",
    },
    {
      path: "web/src/og-image.tsx",
      pattern: new RegExp(`>v${ROOT_VERSION}<`),
      label: "OG image version badge",
    },
  ];

  for (const check of checks) {
    const content = readFileSync(check.path, "utf8");
    expect(content).toMatch(check.pattern);
  }
});

test("npm package manifest includes only the CLI launcher from bin", () => {
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));

  expect(pkg.files).toContain("bin/keating.js");
  expect(pkg.files).not.toContain("bin/");
});

test("runtime discovery finds Keating's bundled pi coding agent", async () => {
  const packageRoot = await mkdtemp(join(tmpdir(), "keating-package-root-"));
  const workdir = await mkdtemp(join(tmpdir(), "keating-runtime-cwd-"));
  const cliPath = join(packageRoot, "node_modules", "@mariozechner", "pi-coding-agent", "dist", "cli.js");

  await mkdir(join(cliPath, ".."), { recursive: true });
  await writeFile(cliPath, "console.log('fake pi');\n", "utf8");
  await writeFile(configPath(workdir), JSON.stringify({ pi: { runtimePreference: "embedded-only" } }), "utf8");

  const previous = process.env.KEATING_PACKAGE_ROOT_OVERRIDE;
  process.env.KEATING_PACKAGE_ROOT_OVERRIDE = packageRoot;
  try {
    const report = await detectAiRuntime(workdir);
    expect(report.selected?.kind).toBe("embedded-keating");
    expect(report.selected?.cliPath).toBe(cliPath);
  } finally {
    if (previous === undefined) delete process.env.KEATING_PACKAGE_ROOT_OVERRIDE;
    else process.env.KEATING_PACKAGE_ROOT_OVERRIDE = previous;
    await rm(packageRoot, { recursive: true, force: true });
    await rm(workdir, { recursive: true, force: true });
  }
});

test("dotenv startup output is quiet unless Keating debug is enabled", () => {
  const result = spawnSync("bun", ["--eval", "import './src/core/verification.ts';"], {
    cwd: process.cwd(),
    encoding: "utf8",
    env: {
      ...process.env,
      DEBUG: "",
      KEATING_DEBUG: "",
    },
  });

  expect(result.status).toBe(0);
  expect(result.stdout).not.toContain("injected env");
  expect(result.stderr).not.toContain("injected env");
});

test.serial("shell syncs configured Pi packages into Keating's isolated Pi settings", async () => {
  const workdir = await mkdtemp(join(tmpdir(), "keating-packages-cwd-"));
  const bindir = await mkdtemp(join(tmpdir(), "keating-packages-bin-"));
  const capturePath = join(workdir, "settings-capture.json");
  const piPath = join(bindir, "pi");

  await writeFile(piPath, `#!/bin/sh
if [ "$1" = "--version" ]; then
  echo "1.0.0"
  exit 0
fi
node -e "const fs=require('node:fs'); const path=require('node:path'); const cwd=process.cwd(); fs.writeFileSync(process.argv[1], fs.readFileSync(path.join(cwd, '.keating', 'pi-config', 'settings.json'), 'utf8'))" "${capturePath}" "$@"
`, "utf8");
  await chmod(piPath, 0o755);
  await writeFile(configPath(workdir), JSON.stringify({
    pi: {
      runtimePreference: "standalone-only",
      defaultProvider: "openai",
      defaultModel: "gpt-5.2",
      packages: ["npm:pi-subagents", "npm:pi-subagents", "npm:pi-web-access"]
    }
  }), "utf8");

  const previous = {
    PATH: process.env.PATH,
    OPENAI_API_KEY: process.env.OPENAI_API_KEY
  };
  process.env.PATH = `${bindir}:${process.env.PATH ?? ""}`;
  process.env.OPENAI_API_KEY = "openai-test-key";

  try {
    const code = await launchShell(workdir, ["hello"]);
    const settings = JSON.parse(await readFile(capturePath, "utf8"));
    expect(code).toBe(0);
    expect(settings.packages).toEqual(["npm:pi-subagents", "npm:pi-web-access"]);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(workdir, { recursive: true, force: true });
    await rm(bindir, { recursive: true, force: true });
  }
});

test.serial("shell falls back from unauthenticated Google default to configured OpenAI credentials", async () => {
  const workdir = await mkdtemp(join(tmpdir(), "keating-auth-cwd-"));
  const bindir = await mkdtemp(join(tmpdir(), "keating-auth-bin-"));
  const capturePath = join(workdir, "args.json");
  const piPath = join(bindir, "pi");

  await writeFile(piPath, `#!/bin/sh
if [ "$1" = "--version" ]; then
  echo "1.0.0"
  exit 0
fi
node -e "require('node:fs').writeFileSync(process.argv[1], JSON.stringify({ args: process.argv.slice(2), openai: process.env.OPENAI_API_KEY || '', gemini: process.env.GEMINI_API_KEY || '' }))" "${capturePath}" "$@"
`, "utf8");
  await chmod(piPath, 0o755);
  await writeFile(configPath(workdir), JSON.stringify({
    pi: {
      runtimePreference: "standalone-only",
      defaultProvider: "google",
      defaultModel: "gemini-3.1-pro-preview",
      defaultThinking: "medium"
    }
  }), "utf8");

  const previous = {
    PATH: process.env.PATH,
    GEMINI_API_KEY: process.env.GEMINI_API_KEY,
    GOOGLE_API_KEY: process.env.GOOGLE_API_KEY,
    OPENAI_API_KEY: process.env.OPENAI_API_KEY,
    ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
    ANTHROPIC_OAUTH_TOKEN: process.env.ANTHROPIC_OAUTH_TOKEN,
    OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
    ZYPHRA_API_KEY: process.env.ZYPHRA_API_KEY
  };
  process.env.PATH = `${bindir}:${process.env.PATH ?? ""}`;
  delete process.env.GEMINI_API_KEY;
  delete process.env.GOOGLE_API_KEY;
  process.env.OPENAI_API_KEY = "openai-test-key";
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_OAUTH_TOKEN;
  delete process.env.OPENROUTER_API_KEY;
  delete process.env.ZYPHRA_API_KEY;

  try {
    const code = await launchShell(workdir, ["hello"]);
    const captured = JSON.parse(await readFile(capturePath, "utf8"));
    expect(code).toBe(0);
    expect(captured.args).toContain("--provider");
    expect(captured.args[captured.args.indexOf("--provider") + 1]).toBe("openai");
    expect(captured.args[captured.args.indexOf("--model") + 1]).toBe("gpt-5.5");
    expect(captured.openai).toBe("openai-test-key");
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(workdir, { recursive: true, force: true });
    await rm(bindir, { recursive: true, force: true });
  }
});

test.serial("shell opens and reports actionable in-TUI credential setup when no supported provider is configured", async () => {
  const workdir = await mkdtemp(join(tmpdir(), "keating-auth-missing-cwd-"));
  const bindir = await mkdtemp(join(tmpdir(), "keating-auth-missing-bin-"));
  const capturePath = join(workdir, "args.json");
  const piPath = join(bindir, "pi");

  await writeFile(piPath, `#!/bin/sh
if [ "$1" = "--version" ]; then
  echo "1.0.0"
  exit 0
fi
node -e "require('node:fs').writeFileSync(process.argv[1], JSON.stringify({ args: process.argv.slice(2), missing: process.env.KEATING_AUTH_MISSING_PROVIDER || '' }))" "${capturePath}" "$@"
exit 0
`, "utf8");
  await chmod(piPath, 0o755);
  await writeFile(configPath(workdir), JSON.stringify({
    pi: {
      runtimePreference: "standalone-only",
      defaultProvider: "google",
      defaultModel: "gemini-3.1-pro-preview"
    }
  }), "utf8");

  const previous = {
    PATH: process.env.PATH,
    GEMINI_API_KEY: process.env.GEMINI_API_KEY,
    GOOGLE_API_KEY: process.env.GOOGLE_API_KEY,
    OPENAI_API_KEY: process.env.OPENAI_API_KEY,
    ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
    ANTHROPIC_OAUTH_TOKEN: process.env.ANTHROPIC_OAUTH_TOKEN,
    OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
    INCEPTION_API_KEY: process.env.INCEPTION_API_KEY,
    ZYPHRA_API_KEY: process.env.ZYPHRA_API_KEY
  };
  process.env.PATH = `${bindir}:${process.env.PATH ?? ""}`;
  delete process.env.GEMINI_API_KEY;
  delete process.env.GOOGLE_API_KEY;
  delete process.env.OPENAI_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_OAUTH_TOKEN;
  delete process.env.OPENROUTER_API_KEY;
  delete process.env.INCEPTION_API_KEY;
  delete process.env.ZYPHRA_API_KEY;

  const previousError = console.error;
  const errors: string[] = [];
  console.error = (...args: unknown[]) => {
    errors.push(args.map(String).join(" "));
  };
  try {
    const code = await launchShell(workdir, ["hello"]);
    const captured = JSON.parse(await readFile(capturePath, "utf8"));
    const message = errors.join("\n");
    expect(code).toBe(0);
    expect(captured.missing).toBe("google");
    expect(captured.args).toContain("--provider");
    expect(captured.args[captured.args.indexOf("--provider") + 1]).toBe("google");
    expect(message).toContain("export GEMINI_API_KEY=your_google_ai_studio_key");
    expect(message).toContain("OPENAI_API_KEY");
    expect(message).toContain("/login google");
    expect(message).toContain("/setup");
  } finally {
    console.error = previousError;
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(workdir, { recursive: true, force: true });
    await rm(bindir, { recursive: true, force: true });
  }
});
