import { definePlugin } from "nitro";
import { guardUpgradeSockets } from "../utils/upgrade-socket-errors";

/** Plugins run before the server listens, so every upgrade socket is covered. */
export default definePlugin(() => {
  guardUpgradeSockets();
});
