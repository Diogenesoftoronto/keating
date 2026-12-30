/**
 * Pi reaches Amazon Bedrock through Amazon's own library, which does not use
 * `fetch` and answers in a binary form of its own.
 */
import { dirname } from "node:path";
import { Readable } from "node:stream";

/** A message of the binary form: what it is, its name, and its content or the words of an error. */
export type Frame = [kind: "event" | "exception" | "error", name: string, content: unknown];

export interface Sent {
  url: string;
  headers: [string, string][];
  body: string;
}

/** Without the first the library would speak HTTP/2, which cannot be caught here. The others keep this computer's own settings out. */
const settings: Record<string, string> = {
  AWS_BEDROCK_FORCE_HTTP1: "1",
  AWS_CONFIG_FILE: "/dev/null",
  AWS_SHARED_CREDENTIALS_FILE: "/dev/null",
  AWS_EC2_METADATA_DISABLED: "true",
  AWS_MAX_ATTEMPTS: "1",
};

/** While `work` runs, `answer` stands between Amazon's library and the network. */
export async function withoutAmazon<T>(
  pi: string,
  answer: (sent: Sent) => { status: number; headers: Record<string, string>; body: string | Frame[] },
  work: () => Promise<T>,
): Promise<T> {
  const handler = Bun.resolveSync("@smithy/node-http-handler", dirname(pi));
  const { NodeHttpHandler } = await import(handler);
  const { EventStreamCodec } = await import(Bun.resolveSync("@smithy/core/event-streams", dirname(handler)));
  const codec = new EventStreamCodec((bytes: Uint8Array) => Buffer.from(bytes).toString(), (text: string) => Buffer.from(text));
  const text = (value: unknown) => ({ type: "string", value });
  const encode = ([kind, name, content]: Frame) => {
    const says = kind === "error" ? { ":error-code": text(name), ":error-message": text(content) } : { [`:${kind}-type`]: text(name), ":content-type": text("application/json") };
    return codec.encode({ headers: { ":message-type": text(kind), ...says }, body: Buffer.from(kind === "error" ? "" : JSON.stringify(content)) });
  };

  const { handle } = NodeHttpHandler.prototype;
  const own = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.startsWith("AWS_")));
  const forget = (values: object) => Object.keys(values).forEach((name) => delete process.env[name]);
  forget(own);
  Object.assign(process.env, settings);
  NodeHttpHandler.prototype.handle = async (sent: { protocol: string; hostname: string; port?: number; path: string; headers: Record<string, string>; body: Uint8Array }) => {
    const headers = Object.entries(sent.headers).map(([name, value]): [string, string] => [name.toLowerCase(), value]);
    const host = sent.port ? `${sent.hostname}:${sent.port}` : sent.hostname;
    const { status, headers: told, body } = answer({ url: `${sent.protocol}//${host}${sent.path}`, headers, body: Buffer.from(sent.body).toString() });
    const bytes = typeof body === "string" ? Buffer.from(body) : Buffer.concat(body.map(encode));
    return { response: { statusCode: status, headers: told, body: Readable.from(bytes.length ? [bytes] : []) } };
  };
  try {
    return await work();
  } finally {
    NodeHttpHandler.prototype.handle = handle;
    forget(settings);
    Object.assign(process.env, own);
  }
}
