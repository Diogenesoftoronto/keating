/** The subjects that the learning page sorts topics into, with the words by which it knows them. */
import { join } from "node:path";
import { USAGE_TOPIC_CATEGORIES, buildTopicHierarchy } from "../../../web/src/components/usage-topic-groups.js";
import { contractDirectory } from "./contract.js";

export const topicCategoriesPath = join(contractDirectory, "topic-categories.json");

const types = { plan: 0, map: 0, animation: 0, verification: 0 };

export const writeTopicCategories = (): string => {
  const lines = USAGE_TOPIC_CATEGORIES.map(({ key, label, color, keywords }) => {
    const [domain] = buildTopicHierarchy([{ key, label, color, count: 1, topics: [], types }]).children;
    return `  ${JSON.stringify({ key, label, domain: { key: domain.key, label: domain.label }, keywords })}`;
  });
  return `[\n${lines.join(",\n")}\n]\n`;
};
