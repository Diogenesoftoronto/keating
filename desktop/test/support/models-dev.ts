/** How the web app brings its list of models up to date from models.dev. The Rust app is held to the same. */
import { catalogModelsFromModelsDev, familyPreferenceIds } from "../../../packages/runtime-config/src/index.js";

export { parseModelsDevCatalog } from "../../../web/src/lib/models-dev-catalog.js";

/** The models of these families, the best first. */
export const preferred = (catalog: unknown, provider: string, families: string[]) =>
  familyPreferenceIds(catalogModelsFromModelsDev(catalog, [provider]), provider, families);

/** The order of the names in the picker. */
export const inOrder = (names: string[]) => [...names].sort((one, other) => one.localeCompare(other));
