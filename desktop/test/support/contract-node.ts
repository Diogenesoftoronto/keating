/**
 * Runs the cases that need real pipes and sockets under Node, the engine inside
 * Electron; Bun's differ. Prints one line for every step that went otherwise.
 *
 *   node --experimental-transform-types contract-node.ts <workspace|sign-in>
 */
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cases, expand, matches } from "./contract.ts";
import { NativeWorkspaceService } from "../../src/native-runtime.ts";
import { startOAuthCallbackReceiver } from "../../src/oauth-callback.ts";
import { plant } from "./contract-tree.ts";

const shown = (value: unknown) => { const text = JSON.stringify(value) ?? "nothing"; return text.length > 300 ? `${text.slice(0, 300)}…` : text; };
let steps = 0;
const problems: string[] = [];

async function workspace(): Promise<void> {
  // The groups have nothing in common, so they need not wait for each other.
  await Promise.all(cases("workspace-operations").groups.map(async (group: any) => {
    if (group.posix && process.platform === "win32") return;
    const home = await realpath(await mkdtemp(join(tmpdir(), "keating-contract-")));
    const root = join(home, "workspace");
    const outside = join(home, "outside");
    await plant({ root, outside, tree: group.tree });
    const service = new NativeWorkspaceService(root);
    const names = new Map<string, string>();
    const named = (value: any): any => typeof value === "string" ? value.replace(/^\{(\w+)\}$/, (text, name) => names.get(name) ?? text)
      : Array.isArray(value) ? value.map(named)
      : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([name, item]) => [name, named(item)])) : value;
    try {
      for (const [index, step] of group.steps.entries()) {
        steps += 1;
        const label = `${group.name}, step ${index + 1} (${step.operation})`;
        const payload = named(expand(step.payload));
        const expected = named(expand(step.result ?? step.includes ?? step.eventually));
        const deadline = Date.now() + 5000;
        for (;;) {
          let answer: any, failure: string | undefined;
          try { answer = await service.execute(step.operation, payload); }
          catch (error) { failure = (error as Error).message; }
          if (step.as && answer) names.set(step.as, answer.processId);
          const right = step.fails ? failure !== undefined
            : step.error !== undefined ? failure === step.error
            : failure === undefined && matches(answer, expected, step.result !== undefined);
          if (right) break;
          if (step.eventually && Date.now() < deadline) { await new Promise((resolve) => setTimeout(resolve, 10)); continue; }
          problems.push(`${label}: ${failure === undefined ? shown(answer) : `error ${shown(failure)}`} instead of ${step.fails ? "a failure" : step.error !== undefined ? `error ${shown(step.error)}` : shown(expected)}`);
          break;
        }
      }
    } finally {
      await service.stop();
      await rm(home, { recursive: true, force: true });
    }
  }));
}

function exchange(port: number, text: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, "127.0.0.1", () => socket.write(text));
    let answer = "";
    const finish = () => { socket.destroy(); resolve(answer); };
    socket.setEncoding("utf8");
    socket.setTimeout(4000, finish);
    socket.on("data", (chunk) => {
      answer += chunk;
      const head = answer.indexOf("\r\n\r\n");
      if (head < 0) return;
      const length = /content-length: (\d+)/i.exec(answer.slice(0, head));
      if (text.startsWith("HEAD") || (length && Buffer.byteLength(answer.slice(head + 4)) >= Number(length[1]))) finish();
    });
    socket.on("end", finish);
    socket.on("error", reject);
  });
}

async function signIn(): Promise<void> {
  const { requests } = cases("oauth");
  const state = "s".repeat(40), other = "o".repeat(40);
  const filled = (text: string) => text.replaceAll("{state}", state).replaceAll("{other}", other);
  const delivered: string[] = [];
  const started = await startOAuthCallbackReceiver({ expectedState: state, port: 0, onCallback: ({ url }) => { delivered.push(url.toString()); } });
  if (!started.available) throw new Error(started.message);
  const { origin, configuration } = started.receiver;
  try {
    for (const step of requests.cases) {
      steps += 1;
      const before = delivered.length;
      const answer = await exchange(configuration.port, filled(step.send));
      const status = Number(/^HTTP\/1\.1 (\d{3})/.exec(answer)?.[1]);
      const label = shown(step.send.split("\r\n")[0]);
      if (status !== step.status) problems.push(`${label}: status ${status} instead of ${step.status}`);
      if (status === 405 && !/^allow: GET\r?$/im.test(answer)) problems.push(`${label}: does not say that GET is allowed`);
      if (answer.includes(state) || answer.includes("abc")) problems.push(`${label}: the answer repeats the request`);
      const expected = step.delivered ? [origin + filled(step.delivered)] : [];
      if (!matches(delivered.slice(before), expected, true)) problems.push(`${label}: delivered ${shown(delivered.slice(before))} instead of ${shown(expected)}`);
    }
  } finally { await started.receiver.stop(); }
}

await (process.argv[2] === "workspace" ? workspace() : signIn());
console.log(JSON.stringify({ steps, problems }));
