import { mock } from "bun:test";

/**
 * Electron as the desktop code imports it. Bun runs all test files in one
 * process and keeps the first set of names a mocked module had, so there is one
 * mock with every name, and each test file fills in the parts it uses.
 */
export const electron = {
  handlers: new Map<string, (event: any, ...values: any[]) => any>(),
  exposed: {} as Record<string, unknown>,
  listeners: new Map<string, Set<(event: unknown, value: unknown) => void>>(),
  invoke: async (channel: string, ..._values: any[]): Promise<unknown> => { throw new Error(`Unexpected channel ${channel}`); },
};

mock.module("electron", () => ({
  ipcMain: {
    handle: (channel: string, handler: any) => { electron.handlers.set(channel, handler); },
    removeHandler: (channel: string) => { electron.handlers.delete(channel); },
  },
  contextBridge: { exposeInMainWorld: (name: string, api: unknown) => { electron.exposed[name] = api; } },
  ipcRenderer: {
    invoke: (channel: string, ...values: unknown[]) => electron.invoke(channel, ...values),
    on: (channel: string, listener: any) => { electron.listeners.set(channel, (electron.listeners.get(channel) ?? new Set()).add(listener)); },
    removeListener: (channel: string, listener: any) => { electron.listeners.get(channel)?.delete(listener); },
  },
}));
