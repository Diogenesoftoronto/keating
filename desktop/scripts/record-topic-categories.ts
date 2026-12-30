/**
 * Writes the subjects that the learning page sorts topics into to `desktop/contract/topic-categories.json`:
 *
 *   bun desktop/scripts/record-topic-categories.ts
 */
import { writeFileSync } from "node:fs";
import { topicCategoriesPath, writeTopicCategories } from "../test/support/topic-categories.ts";

writeFileSync(topicCategoriesPath, writeTopicCategories());
console.log(`wrote ${topicCategoriesPath}`);
