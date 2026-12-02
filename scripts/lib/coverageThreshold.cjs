/**
 * @file A workspace's jest coverage thresholds, as its jest configuration
 * reads them: from the `coverageThreshold` section of
 * `scripts/ratchet-baseline.json`, where `scripts/coverage-thresholds.mjs`
 * holds each one to the same section at the change's base, so a threshold
 * may rise in a change and never fall.
 *
 * CommonJS, so that a jest configuration of either kind (`.cjs`, `.mjs`)
 * can take it.
 *
 * @module
 */

const { readFileSync } = require('node:fs');
const { join } = require('node:path');

/**
 * Reads one workspace's thresholds.
 *
 * @param {string} workspace - The workspace, from the repository's root (`packages/chell`).
 * @returns {Record<string, Record<string, number>>} Its thresholds, as jest's `coverageThreshold` takes them.
 * @throws {Error} When the baseline file names none for it: a configuration with no thresholds is not one that passes.
 */
function coverageThreshold_read(workspace) {
  const baseline = JSON.parse(readFileSync(join(__dirname, '..', 'ratchet-baseline.json'), 'utf8'));
  const threshold = baseline.coverageThreshold?.[workspace];
  if (threshold === undefined) throw new Error(`scripts/ratchet-baseline.json has no coverageThreshold for ${workspace}`);
  return threshold;
}

module.exports = { coverageThreshold_read };
