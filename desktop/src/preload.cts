import { contextBridge, ipcRenderer } from "electron";
import type { KeatingOfflineBridge } from "./offline-contract.js";
import type {
  P2PRpcMethod,
  P2PRpcResponse,
  P2PEvent,
} from "@keating/p2p-core";

// Sandboxed Electron preloads execute in a restricted CommonJS environment.
// Keep runtime dependencies limited to Electron while sharing only types with
// the ESM P2P package.
const P2P_IPC_CHANNEL = "keating:p2p:rpc";
const P2P_EVENT_CHANNEL = "keating:p2p:event";
const CREDENTIAL_IPC_CHANNEL = "keating:credentials:rpc";
const OAUTH_CALLBACK_IPC_CHANNEL = "keating:oauth-callback";
// Keep this fixed allowlist aligned with oauth-callback.ts. Sandboxed preloads
// cannot import runtime modules from the ESM main process.
const OAUTH_CALLBACK_ROUTES: Record<string, string> = {
  "http://127.0.0.1:1455": "/auth/callback",
  "http://127.0.0.1:53692": "/callback",
  "http://127.0.0.1:53693": "/notorganic/callback",
};
type DesktopOAuthProvider = "openai-codex" | "anthropic" | "notorganic";
const MAX_OAUTH_CALLBACK_URL_LENGTH = 4 * 1024;

/**
 * The ONLY surface the renderer sees. No raw ipcRenderer is exposed. Each call
 * round-trips one P2PRpcRequest and unwraps the P2PRpcResponse.
 *
 * web/src/lib/p2p-storage-backend.ts consumes `window.keatingP2P`.
 */
export interface KeatingP2PBridge {
  call<T = unknown>(method: P2PRpcMethod, params?: Record<string, unknown>): Promise<T>;
  onPeerStats(listener: (stats: P2PEvent["payload"]) => void): () => void;
}

export interface KeatingCredentialBridge {
  status(): Promise<{ persistence: "encrypted" | "session" }>;
  get(id: string): Promise<string | null>;
  set(id: string, value: string): Promise<void>;
  delete(id: string): Promise<void>;
  keys(): Promise<string[]>;
  has(id: string): Promise<boolean>;
  clear(): Promise<void>;
}

export interface KeatingDesktopBridge {
  prepareOAuthCallback(state: string, provider?: DesktopOAuthProvider): Promise<{ available: boolean }>;
  cancelOAuthCallback(): Promise<void>;
  getNativeRuntime(): Promise<{ projectRoot: string }>;
  executeNative(operation: string, payload?: unknown): Promise<unknown>;
  onOAuthCallback(listener: (callbackUrl: string) => void): () => void;
}

let seq = 0;

function jsonCompatibleParams(
  params?: Record<string, unknown>,
): Record<string, unknown> | undefined {
  if (params === undefined) return undefined;
  const serialized = JSON.stringify(params);
  if (serialized === undefined) {
    throw new Error("P2P RPC parameters must be JSON-compatible");
  }
  return JSON.parse(serialized) as Record<string, unknown>;
}

const bridge: KeatingP2PBridge = {
  async call<T>(method: P2PRpcMethod, params?: Record<string, unknown>): Promise<T> {
    const id = `${Date.now()}-${seq++}`;
    const res = (await ipcRenderer.invoke(P2P_IPC_CHANNEL, {
      id,
      method,
      params: jsonCompatibleParams(params),
    })) as P2PRpcResponse<T>;
    if (!res.ok) throw new Error(res.error?.message ?? "P2P RPC failed");
    return res.result as T;
  },
  onPeerStats(listener) {
    const handler = (_e: unknown, evt: P2PEvent) => {
      if (evt.type === "peerstats") listener(evt.payload);
    };
    ipcRenderer.on(P2P_EVENT_CHANNEL, handler);
    return () => ipcRenderer.removeListener(P2P_EVENT_CHANNEL, handler);
  },
};

contextBridge.exposeInMainWorld("keatingP2P", bridge);

async function credentialCall<T>(method: string, params?: Record<string, unknown>): Promise<T> {
  const id = `credential-${Date.now()}-${seq++}`;
  // The main process refuses a field that is there without a value.
  const response = (await ipcRenderer.invoke(CREDENTIAL_IPC_CHANNEL, {
    id,
    method,
    ...(params && { params: jsonCompatibleParams(params) }),
  })) as { ok: boolean; result?: T; error?: { message?: string } };
  if (!response.ok) throw new Error(response.error?.message ?? "Secure credential storage failed");
  return response.result as T;
}

const credentialBridge: KeatingCredentialBridge = {
  status: () => credentialCall("status"),
  get: (id) => credentialCall("get", { id }),
  set: (id, value) => credentialCall("set", { id, value }),
  delete: (id) => credentialCall("delete", { id }),
  keys: () => credentialCall("keys"),
  has: (id) => credentialCall("has", { id }),
  clear: () => credentialCall("clear"),
};

contextBridge.exposeInMainWorld("keatingCredentials", credentialBridge);

const oauthCallbackListeners = new Set<(callbackUrl: string) => void>();
let pendingOAuthCallback: string | null = null;

function acceptedOAuthCallbackUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_OAUTH_CALLBACK_URL_LENGTH) return null;
  try {
    const parsed = new URL(value);
    if (OAUTH_CALLBACK_ROUTES[parsed.origin] !== parsed.pathname || parsed.username || parsed.password || parsed.hash) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

ipcRenderer.on(OAUTH_CALLBACK_IPC_CHANNEL, (_event: unknown, value: unknown) => {
  const callbackUrl = acceptedOAuthCallbackUrl(value);
  if (!callbackUrl) return;
  if (oauthCallbackListeners.size === 0) {
    pendingOAuthCallback = callbackUrl;
    return;
  }
  for (const listener of oauthCallbackListeners) listener(callbackUrl);
});

const desktopBridge: KeatingDesktopBridge = {
  prepareOAuthCallback: (state, provider = "openai-codex") => {
    pendingOAuthCallback = null;
    return ipcRenderer.invoke("keating:oauth:prepare", state, provider);
  },
  cancelOAuthCallback: () => {
    pendingOAuthCallback = null;
    return ipcRenderer.invoke("keating:oauth:cancel");
  },
  getNativeRuntime: () => ipcRenderer.invoke("keating:native:rpc", { operation: "runtime.info" }),
  executeNative: (operation, payload) => ipcRenderer.invoke("keating:native:rpc", { operation, payload }),
  onOAuthCallback(listener) {
    oauthCallbackListeners.add(listener);
    const pending = pendingOAuthCallback;
    if (pending) {
      pendingOAuthCallback = null;
      queueMicrotask(() => {
        if (oauthCallbackListeners.has(listener)) listener(pending);
      });
    }
    return () => oauthCallbackListeners.delete(listener);
  },
};

contextBridge.exposeInMainWorld("keatingDesktop", desktopBridge);

const offlineBridge: KeatingOfflineBridge = {
  supportedJudgementModels: ["mlboydaisuke/MiniCPM5-2B-LiteRT", "SupersonicLabs/Julia-1-ONNX@82a2fadf8fccfccdc5fd4e1009ba8f1a265eb7a8/keating-scorer-v1/ort-1.29.0-cpu/tokenizers-0.1.3-metaspace-split-strict-v1/context2048-head512/threads4"],
  supportedModels: ["mlboydaisuke/MiniCPM5-2B-LiteRT", "litert-community/gemma-4-E4B-it-litert-lm", "prism-ml/Ternary-Bonsai-2-27B-gguf"],
  status: (modelId) => ipcRenderer.invoke("keating:offline:rpc", "status", modelId),
  download: (modelId) => ipcRenderer.invoke("keating:offline:rpc", "download", modelId),
  cancelDownload: (modelId) => ipcRenderer.invoke("keating:offline:rpc", "cancelDownload", modelId),
  remove: (modelId) => ipcRenderer.invoke("keating:offline:rpc", "remove", modelId),
  generate: (request) => ipcRenderer.invoke("keating:offline:rpc", "generate", request),
  cancelGeneration: () => ipcRenderer.invoke("keating:offline:rpc", "cancelGeneration"),
  scoreLabels: (request) => ipcRenderer.invoke("keating:offline:rpc", "scoreLabels", request),
  cancelScoring: (requestId) => ipcRenderer.invoke("keating:offline:rpc", "cancelScoring", requestId),
  unloadJudgement: () => ipcRenderer.invoke("keating:offline:rpc", "unloadJudgement"),
};
contextBridge.exposeInMainWorld("keatingOffline", offlineBridge);
