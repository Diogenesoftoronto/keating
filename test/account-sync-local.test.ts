import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile, mkdir, symlink, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { learnerWords } from "../shared/learner-words.js";
import { accountSyncDirectory, accountSyncSessionPath, captureNativeSession, CliAccountSyncLocal, isCurrentAccountSyncDirectory, materializeNativeSession, withAccountSyncLease } from "../src/core/account-sync-local.js";
import { accountSyncAuthPath, writeAccountSyncJson } from "../src/core/account-sync-auth.js";
import { emptyChatSyncState } from "../shared/account-sync/chat-sync-state.js";

const at = "2026-11-06T00:00:00.000Z";
const header = { type: "session", version: 3, id: "native-session", timestamp: at, cwd: "/original/device" };
const entries = [
  { type: "message", id: "root", parentId: null, timestamp: at, message: { role: "user", content: "first", timestamp: 1 } },
  { type: "custom", id: "custom", parentId: "root", timestamp: at, customType: "learning-state", data: { score: 0.7 } },
  { type: "message", id: "branch-a", parentId: "custom", timestamp: at, message: { role: "user", content: "branch A", timestamp: 2 } },
  { type: "message", id: "branch-b", parentId: "root", timestamp: at, message: { role: "user", content: "branch B", timestamp: 3 } },
];
const jsonl = [header, ...entries].map(row => JSON.stringify(row)).join("\n") + "\n";

describe("terminal account sync local materialization", () => {
  test("recovers an abandoned lease and releases it after failure", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "keating-sync-local-"));
    try {
      const path = join(cwd, ".keating/pi-config/account-sync-lease.json");
      await mkdir(join(cwd, ".keating/pi-config"), { recursive: true }); await writeFile(path, "{}");
      await mkdir(path + ".lock"); const old = new Date(Date.now() - 60_000); await utimes(path + ".lock", old, old);
      expect(await withAccountSyncLease(cwd, async () => "recovered")).toBe("recovered");
      await expect(withAccountSyncLease(cwd, async () => { throw new Error("interrupted operation"); })).rejects.toThrow("interrupted");
      expect(await withAccountSyncLease(cwd, async () => "released")).toBe("released");
    } finally { await rm(cwd, { recursive: true, force: true }); }
  });
  test("preserves complete native branches and custom state while exposing selected transcript", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "keating-sync-local-"));
    try {
      const path = join(cwd, "fixture.jsonl"); await writeFile(path, jsonl);
      const portable = await captureNativeSession(path);
      expect(portable.data.nativeSession?.entries).toEqual(entries);
      expect(portable.data.messages.map(message => message.content)).toEqual(["first", "branch B"]);
      const restored = materializeNativeSession(portable, cwd).trim().split("\n").map(line => JSON.parse(line));
      expect(restored.slice(1)).toEqual(entries);
      portable.data.messages.push({ role: "user", content: "continued on browser", timestamp: 4 });
      const continued = materializeNativeSession(portable, cwd).trim().split("\n").map(line => JSON.parse(line));
      expect(continued.slice(1, 1 + entries.length)).toEqual(entries);
      expect(continued.some(row => row.message?.content === "continued on browser")).toBe(true);
    } finally { await rm(cwd, { recursive: true, force: true }); }
  });

  test("adoption is explicit, empty device pulls do not delete, and repeated materialization is stable", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "keating-sync-local-"));
    try {
      const source = join(cwd, "fixture.jsonl"); await writeFile(source, jsonl);
      const a = new CliAccountSyncLocal(join(cwd, "a"), cwd); const b = new CliAccountSyncLocal(join(cwd, "b"), cwd);
      expect((await a.reconcile(null)).entries).toHaveLength(0);
      await a.adopt(source);
      const state = await a.reconcile(null);
      const pulled = await b.reconcile(state);
      expect(pulled).toEqual(state);
      expect(await b.reconcile(emptyChatSyncState())).toEqual(state);
      expect(await b.reconcile(state)).toEqual(state);
      expect(await readFile(source, "utf8")).toBe(jsonl);
      await rm(accountSyncSessionPath(join(cwd, "a"), header.id));
      const deleted = await a.reconcile(null);
      expect(deleted.entries[0]?.session).toBeNull();
      expect((await b.reconcile(deleted)).entries[0]?.session).toBeNull();
    } finally { await rm(cwd, { recursive: true, force: true }); }
  });

  test("messages with files from older web chats are readable here, and the synced chat keeps them as they were", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "keating-sync-local-"));
    try {
      const essay = { type: "document", fileName: "essay.txt", mimeType: "text/plain", content: "", extractedText: "I was the one who wrote this." };
      const drawing = { type: "image", fileName: "a.png", mimeType: "image/png", content: "aW1hZ2U=" };
      const messages = [
        { role: "user-with-attachments", content: "Read my essay.", attachments: [essay, drawing], timestamp: 1 },
        { role: "user", content: "And then?", timestamp: 2 },
      ];
      const data = { id: "older-web-chat", title: "Essay", model: { id: "m", provider: "p" }, thinkingLevel: "off", messages, createdAt: at, lastModified: at };
      const metadata = { id: data.id, title: data.title, createdAt: at, lastModified: at, messageCount: 2, thinkingLevel: "off", usage: { cost: {} }, preview: "" };
      const remote = { schemaVersion: 1, kind: "keating-chat-sync", entries: [{ id: data.id, version: 1, writer: "web", session: { data, metadata } }] } as never;
      const directory = join(cwd, "sessions"); const path = accountSyncSessionPath(directory, data.id);
      const local = new CliAccountSyncLocal(directory, cwd);
      const pulled = await local.reconcile(remote);
      const seen = () => SessionManager.open(path).buildSessionContext().messages as unknown as { role: string; content: { type: string; text?: string; data?: string }[] | string }[];
      expect(seen().map(message => message.role)).toEqual(["user", "user"]);
      expect(seen()[0]!.content).toEqual([
        { type: "text", text: "Read my essay." },
        { type: "text", text: '<attachment name="essay.txt" type="text/plain">\nI was the one who wrote this.\n</attachment>' },
        { type: "image", data: "aW1hZ2U=", mimeType: "image/png" },
      ]);
      expect(learnerWords(seen()[0]!)).toBe("Read my essay.");
      expect(pulled.entries[0]!.session!.data.messages).toEqual(messages as never);

      // A file from before this is repaired where it is, and nothing is sent back to the account for it.
      const rows = (await readFile(path, "utf8")).trim().split("\n").map(line => JSON.parse(line));
      rows.find(row => row.message?.timestamp === 1).message = messages[0];
      const old = rows.map(row => JSON.stringify(row)).join("\n") + "\n"; await writeFile(path, old);
      const journal = join(directory, "journal.json"); const saved = JSON.parse(await readFile(journal, "utf8"));
      saved.fileHashes[data.id] = createHash("sha256").update(old).digest("hex"); await writeFile(journal, JSON.stringify(saved));
      expect(seen().map(message => message.role)).toEqual(["user-with-attachments", "user"]);
      expect(await local.reconcile(null)).toEqual(pulled);
      expect(seen().map(message => message.role)).toEqual(["user", "user"]);

      // Continuing here changes only what was added, and the file does not grow by another copy each time.
      SessionManager.open(path).appendMessage({ role: "user", content: "One more question", timestamp: 3 });
      const continued = await local.reconcile(null);
      expect(continued.entries[0]!.session!.data.messages).toEqual([...messages, { role: "user", content: "One more question", timestamp: 3 }] as never);
      const settled = await readFile(path, "utf8");
      const elsewhere = new CliAccountSyncLocal(join(cwd, "elsewhere"), cwd);
      await elsewhere.reconcile(continued);
      expect((await readFile(accountSyncSessionPath(join(cwd, "elsewhere"), data.id), "utf8")).split("\n").length).toBe(settled.split("\n").length);
    } finally { await rm(cwd, { recursive: true, force: true }); }
  });

  test("partitions by issuer and DID, and rejects account directory symlink escapes", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "keating-sync-local-"));
    try {
      const issuer = "https://api.notorganic.info", did = "did:plc:first";
      const directory = accountSyncDirectory(cwd, issuer, did);
      expect(directory).not.toBe(accountSyncDirectory(cwd, issuer, "did:plc:second"));
      expect(directory).not.toBe(accountSyncDirectory(cwd, "https://other.example", did));
      await writeAccountSyncJson(accountSyncAuthPath(cwd), { issuer, did }); await mkdir(directory, { recursive: true });
      expect(isCurrentAccountSyncDirectory(cwd, directory)).toBe(true);
      await rm(directory, { recursive: true }); await symlink(tmpdir(), directory);
      expect(isCurrentAccountSyncDirectory(cwd, directory)).toBe(false);
    } finally { await rm(cwd, { recursive: true, force: true }); }
  });
});
