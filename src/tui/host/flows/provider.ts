/**
 * Provider connection and model selection: the interactive login flow
 * (method choice, OAuth/device prompts, session refresh) and the model picker.
 */
import { ProviderLoginCancelledError, interactiveProviderChoices, loginProvider } from "../../../runtime/provider-login.js";
import { modelChoices, modelPickerTitle } from "../../model-picker.js";
import { sanitizeDiagnostic } from "../../view-model.js";
import type { HostContext } from "../context.js";
import { busySurfaceNotice, chooseFrom, refreshKnownPiCommands, restoreIdleStatus, tutorIsUp } from "./common.js";

export type ProviderDeps = Pick<HostContext, "client" | "controller" | "cwd" | "dialogs" | "openExternalUrl" | "state" | "view">;

/** `why` is said above the list, for a learner who did not ask for it by name. */
export async function showProviderLogin(deps: ProviderDeps, why?: string): Promise<boolean> {
  const { cwd, client, controller, state, dialogs, openExternalUrl } = deps;
  const { appendEntry, status } = deps.view;
  const { presentSelect, presentTextInput } = dialogs;
  if (busySurfaceNotice(deps, "Provider connection")) return false;
  const provider = await chooseFrom(dialogs, "Connect or repair a provider", interactiveProviderChoices(), ({ name, id, methods, methodLabels, modelCount }) => ({
    option: `${name} (${id}) · ${modelCount} models`,
    row: { label: name, detail: methods.map((method) => methodLabels[method]).filter(Boolean).join(" or "), hint: `${modelCount} model${modelCount === 1 ? "" : "s"}` },
  }), why ? { message: why } : {});
  if (!provider) return false;
  const method = provider.methods.length <= 1 ? provider.methods[0] : await chooseFrom(dialogs, `Connect ${provider.name}`, provider.methods, (candidate) => {
    const label = provider.methodLabels[candidate] ?? candidate;
    return { option: label, row: { label, detail: candidate === "oauth" ? "sign in with a browser" : "paste it here" } };
  });
  if (!method) return false;

  const loginAbort = new AbortController();
  state.activeProviderLoginAbort = loginAbort;
  status.content = `Connecting ${provider.name}… · ^X cancel`;
  try {
    await loginProvider(cwd, provider.id, method, {
      prompt: async (prompt) => {
        if (prompt.type === "select") {
          const labels = prompt.options.map((option) => option.description
            ? `${option.label} · ${option.description}`
            : option.label);
          const value = await presentSelect(prompt.message, labels, {
            initialFocus: "list",
            signal: prompt.signal,
          });
          return value === undefined ? undefined : prompt.options[labels.indexOf(value)]?.id;
        }
        return presentTextInput(prompt.message, undefined, prompt.placeholder, {
          secret: prompt.type === "secret",
          signal: prompt.signal,
          preserveOnCancel: false,
        });
      },
      notify: (event) => {
        if (event.type === "progress") {
          status.content = `${event.message} · ^X cancel`;
          return;
        }
        if (event.type === "auth_url") {
          appendEntry({
            id: `provider-auth-url-${Date.now()}`,
            kind: "notice",
            title: `Authorize ${provider.name}`,
            body: `${event.instructions ?? "Complete sign-in in your browser."}\n\n${event.url}`,
          });
          try { openExternalUrl(event.url); } catch {}
          return;
        }
        appendEntry({
          id: `provider-device-code-${Date.now()}`,
          kind: "notice",
          title: `${provider.name} device login`,
          body: `Open ${event.verificationUri}\n\nEnter this one-time code: ${event.userCode}`,
        });
        try { openExternalUrl(event.verificationUri); } catch {}
      },
    }, { signal: loginAbort.signal });

    status.content = `Refreshing ${provider.name} models in this session…`;
    await client.restart({
      sessionPath: controller.getCurrentSessionPath(),
      env: { KEATING_AUTH_MISSING_PROVIDER: "" },
    });
    await controller.initialize();
    await refreshKnownPiCommands(deps);
    const modelCount = (await client.getAvailableModels()).filter((model) => model.provider === provider.id).length;
    appendEntry({
      id: `provider-connected-${Date.now()}`,
      kind: "notice",
      title: `${provider.name} connected`,
      body: `${modelCount} authenticated model${modelCount === 1 ? "" : "s"} available. The current OpenTUI session was preserved and refreshed.`,
    });
    return true;
  } catch (error) {
    if (error instanceof ProviderLoginCancelledError || loginAbort.signal.aborted) {
      appendEntry({ id: `provider-cancelled-${Date.now()}`, kind: "notice", title: `${provider.name} not connected`, body: "Cancelled. No credential was changed." });
      return false;
    }
    appendEntry({
      id: `provider-login-error-${Date.now()}`,
      kind: "error",
      title: `${provider.name} connection failed`,
      body: `${sanitizeDiagnostic(error)}\n\nNo successful-looking fallback was applied. Retry from the model picker or settings.`,
    });
    return false;
  } finally {
    if (state.activeProviderLoginAbort === loginAbort) state.activeProviderLoginAbort = null;
    if (!state.activeProviderLoginAbort) restoreIdleStatus(deps);
  }
}

/** Connect a provider, then choose which of its models answers. */
export async function connectProvider(deps: ProviderDeps, why?: string): Promise<void> {
  if (await showProviderLogin(deps, why)) await showModelPicker(deps);
}

/** The last row of the model picker, for a model that is not in it yet. */
const CONNECT_PROVIDER = "+ Connect or repair a provider";

/** With nothing to pick from this goes straight to connecting a provider, and says why. */
export async function showModelPicker(deps: ProviderDeps, why = "No provider is connected yet, and nothing can answer until one is."): Promise<void> {
  const { client, controller, state, dialogs } = deps;
  const { appendEntry, status } = deps.view;
  if (busySurfaceNotice(deps, "Model selection") || !await tutorIsUp(deps, "The model list")) return;
  status.content = "Loading authenticated models…";
  try {
    const models = await client.getAvailableModels();
    if (models.length === 0) return await connectProvider(deps, why);
    const current = models.find((model) => `${model.provider}/${model.id}` === state.headerState.model);
    const chosen = await chooseFrom(dialogs, modelPickerTitle(models), [...modelChoices(models, current), null], (choice) => (
      choice
        ? { option: choice.key, row: choice.row }
        : { option: CONNECT_PROVIDER, row: { group: "More", label: "Connect or repair a provider", detail: "sign in, or paste a key" } }
    ));
    if (chosen === undefined) return;
    if (chosen) await controller.setModel(chosen.model.provider, chosen.model.id);
    else await connectProvider(deps);
  } catch (error) {
    appendEntry({
      id: `models-error-${Date.now()}`,
      kind: "error",
      title: "Model picker unavailable",
      body: `${sanitizeDiagnostic(error)}\n\nNo model was changed. Connect or repair a provider in /settings, then retry.`,
    });
  } finally {
    restoreIdleStatus(deps);
  }
}
