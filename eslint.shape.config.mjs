// @ts-check
/**
 * @file The shape checks' ESLint config: no function with a cognitive
 * complexity over 15 (SonarJS: each branch counts, more for each level it
 * is nested in), none with a cyclomatic complexity over 15, and no block
 * nested more than 3 deep.
 *
 * Held by the lint ratchet with a baseline of its own
 * (`npm run lint:shape`, which runs `scripts/eslint-ratchet.mjs` with this
 * config, `scripts/shape-baseline.json` and `--sites`), so each
 * workspace's count of each may only fall, and every finding is listed
 * with its score on every run. The cyclomatic and depth ceilings were the
 * style guide's lint's (`scripts/eslint-baseline.json`) until they moved
 * here; `--moved-from` holds them to that file's ceilings while the base
 * has no shape baseline.
 * Sources only (`src/`), the patterns of `eslint.config.mjs` widened to
 * `.mts` and `.cts`, and no file left out: a data file has no branch to
 * count. No comment in a source can turn a rule off, and each function is
 * scored on its own, a function written inside another included. The
 * rules need no type information, so the parser runs without a project.
 *
 * @module
 */
import sonarjs from 'eslint-plugin-sonarjs';
import tseslint from 'typescript-eslint';

export default [
  {
    files: ['packages/*/src/**/*.{ts,mts,cts}', 'apps/*/src/**/*.{ts,mts,cts}'],
    languageOptions: { parser: tseslint.parser },
    plugins: { sonarjs },
    // No comment in a source turns these rules off: an offender is counted wherever it is. The sources'
    // disable comments name the style guide's rules, which this config does not run, so none is unused here.
    linterOptions: { noInlineConfig: true, reportUnusedDisableDirectives: 'off' },
    rules: {
      'sonarjs/cognitive-complexity': ['error', 15],
      complexity: ['error', 15],
      'max-depth': ['error', 3],
    },
  },
];
