import type { KeatingPiModel } from "../runtime/pty-rpc-client.js";
import type { SacredMenuRow } from "./sacred-menu.js";

export interface TuiModelChoice {
  /** `provider/id`, which no two models share. */
  key: string;
  row: SacredMenuRow;
  model: KeatingPiModel;
}

export function modelKey(model: Pick<KeatingPiModel, "provider" | "id">): string {
  return `${model.provider}/${model.id}`;
}

export function modelName(model: KeatingPiModel): string {
  return model.name?.trim() || model.id;
}

export function formatModelContextWindow(contextWindow: number | undefined): string {
  if (!Number.isFinite(contextWindow) || !contextWindow || contextWindow < 1) return "context unknown";
  if (contextWindow >= 1_000_000) return `${(contextWindow / 1_000_000).toFixed(contextWindow % 1_000_000 === 0 ? 0 : 1)}M ctx`;
  if (contextWindow >= 1_000) return `${Math.round(contextWindow / 1_000)}k ctx`;
  return `${contextWindow} ctx`;
}

function modelCapabilitySummary(model: KeatingPiModel): string {
  const capabilities = [
    formatModelContextWindow(model.contextWindow),
    model.reasoning ? "reasoning" : "fast",
    model.input?.includes("image") ? "vision" : undefined,
  ].filter((value): value is string => Boolean(value));
  return capabilities.join(" · ");
}

/** The whole configured catalog by provider, starting with the provider in use and the model in use. */
export function modelChoices(models: readonly KeatingPiModel[], current?: Pick<KeatingPiModel, "provider" | "id">): TuiModelChoice[] {
  const currentKey = current ? modelKey(current) : "";
  const first = (is: boolean) => (is ? 0 : 1);
  return [...models]
    .filter((model) => Boolean(model.provider && model.id))
    .sort((left, right) => (
      first(left.provider === current?.provider) - first(right.provider === current?.provider)
      || left.provider.localeCompare(right.provider)
      || first(modelKey(left) === currentKey) - first(modelKey(right) === currentKey)
      || modelName(left).localeCompare(modelName(right))
      || left.id.localeCompare(right.id)
    ))
    .map((model) => {
      const key = modelKey(model);
      return {
        key,
        row: { group: model.provider, label: modelName(model), detail: modelCapabilitySummary(model), current: key === currentKey },
        model,
      };
    });
}

export function modelPickerTitle(models: readonly KeatingPiModel[]): string {
  const providers = new Set(models.map((model) => model.provider).filter(Boolean));
  return `Models · ${models.length} configured across ${providers.size} provider${providers.size === 1 ? "" : "s"}`;
}
