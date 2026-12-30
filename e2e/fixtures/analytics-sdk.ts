import fs from 'node:fs';
import path from 'node:path';

/** The build under test. */
export const OUTPUT = path.resolve(process.env.KEATING_E2E_OUTPUT ?? path.join(import.meta.dirname, '../../web/.output'));

/** PostHog's own scripts: beside the build under test or, for a build copied to another folder, this checkout's. */
export const POSTHOG_DIST = [
	path.resolve(OUTPUT, '../node_modules/posthog-js/dist'),
	path.join(import.meta.dirname, '../../web/node_modules/posthog-js/dist'),
].find(folder => fs.existsSync(folder)) ?? '';
