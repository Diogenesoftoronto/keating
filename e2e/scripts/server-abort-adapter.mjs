// Test-only preload (node --import) for server-abort-suite.mjs --suite=credit.
// The hosted routes read their session from event.context.notOrganicSessionAdapter, which a deployment
// registers and this repository does not. This supplies a synthetic one to the built server without
// changing application code: the request context inherits the property from Object.prototype.
// Fake credentials only; the issuer is the loopback stub (see server-abort-shim.mjs).
const adapter = {
  async getProductSession(event) {
    if (event.req.headers.get("x-sv1-session") !== "sv1-fixture-session") return null;
    // The stub reads the upstream behaviour wanted for this request from the proof.
    const mode = event.req.headers.get("x-sv1-mode") ?? "stream";
    return {
      accountId: "did:plc:sv1fixture",
      accessToken: "sv1-fixture-token",
      createDpopProof: async () => `sv1-fixture-proof.sv1-${mode}`,
      pds: { url: "https://sv1-issuer.invalid/pds", accessToken: "sv1-fixture-pds-token" },
    };
  },
};

Object.defineProperty(Object.prototype, "notOrganicSessionAdapter", {
  configurable: true,
  enumerable: false,
  // Only a Nitro request context has `nitro`.
  get() { return this?.nitro ? adapter : undefined; },
  set(value) { Object.defineProperty(this, "notOrganicSessionAdapter", { configurable: true, enumerable: true, writable: true, value }); },
});
