import { describe, expect, test } from "bun:test";

import { webHelpText } from "../src/cli/web-help.js";
import { listenAddress } from "../src/cli/web.js";

describe("web CLI help", () => {
  test("explains every execution mode with actionable commands", () => {
    const help = webHelpText();

    expect(help).toContain("--browser-only-agent");
    expect(help).toContain("--host --allow-local-exec");
    expect(help).toContain("--remote-endpoint=https://sandbox.example.com");
    expect(help).toMatch(/--cloud +Not available yet\./);
    expect(help).not.toContain("keating web 3000 --cloud");
  });

  test("says who can reach the server and how to open it to others", () => {
    const help = webHelpText();

    expect(help).toContain("Only this computer. The server has no password");
    expect(help).toContain("keating web --listen=0.0.0.0");
  });

  test("listens on this computer only, unless another address is asked for", () => {
    expect(listenAddress({}, {})).toEqual({ address: "127.0.0.1", isOpen: false });
    expect(listenAddress({ listen: " " }, { NITRO_HOST: "", HOST: "0.0.0.0" })).toEqual({ address: "127.0.0.1", isOpen: false });
    for (const address of ["localhost", "127.0.0.2", "::1"]) expect(listenAddress({ listen: address }, {})).toEqual({ address, isOpen: false });
    for (const address of ["0.0.0.0", "::", "192.168.1.20", "127.0.0.1.example.org"]) expect(listenAddress({ listen: address }, {})).toEqual({ address, isOpen: true });
    expect(listenAddress({}, { NITRO_HOST: "0.0.0.0" })).toEqual({ address: "0.0.0.0", isOpen: true });
    expect(listenAddress({ listen: "127.0.0.1" }, { NITRO_HOST: "0.0.0.0" }).isOpen).toBe(false);
  });

  test("documents the external protocol and host trust boundary", () => {
    const help = webHelpText();

    expect(help).toContain("<endpoint>/api/agent-runtime/execute");
    expect(help).toContain("KEATING_WEB_REMOTE_AUTH_TOKEN");
    expect(help).toContain("Host mode is intentionally not a sandbox");
  });
});
