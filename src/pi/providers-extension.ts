import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { MERCURY_2_PROFILE, SERVICE_ENDPOINTS } from "../../packages/runtime-config/src/index.js";
import { NOTORGANIC_PROVIDER_ID } from "../core/notorganic-auth.js";
import { createNotOrganicProviderConfig } from "./notorganic-provider.js";

/** Register tutor providers outside Pi's built-in catalog for all Keating runtimes. */
export default function registerKeatingProviders(pi: Pick<ExtensionAPI, "registerProvider">): void {
  pi.registerProvider(NOTORGANIC_PROVIDER_ID, createNotOrganicProviderConfig());
  pi.registerProvider("inception", {
    name: "Inception",
    api: "openai-completions",
    baseUrl: SERVICE_ENDPOINTS.inception,
    apiKey: "$INCEPTION_API_KEY",
    models: [{ ...MERCURY_2_PROFILE, input: [...MERCURY_2_PROFILE.input] }],
  });
}
