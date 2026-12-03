// @ts-check
/**
 * @file Escape-grammar guard: terminal escape sequences are recognised in
 * one place only, menu's ECMA-48 state machine (packages/menu/src/ansi/).
 *
 * Every other module that needs to know what in a text is words and what is
 * control (to strip, measure, split lines, find a cursor save) uses menu's
 * faces: `ansi_strip`, `ansi_width`, `ansi_present`, `AnsiPlainStream`,
 * `AnsiTokenizer`. A second pattern drifts from the grammar and breaks on
 * whatever it did not think of (a split write, an OSC link, a sixel, the C1
 * spellings), so this forbids the obvious reintroductions: a regular
 * expression that names ESC or the C1 CSI (as an escape, `\x1b` `\u001b`
 * `\u{1b}` `\033` `\x9b` `\u009b`, or as the raw byte), a `RegExp` built
 * from such a string, and the npm strippers. A character class that refuses
 * every control character (a name check, `[\u0000-\u001f]`) is a different
 * truth and stays where it is. Writing an escape (`'\x1b[31m'`) stays anyone's; reading
 * one is menu's.
 *
 * Run by `npm run lint:seam` with `--no-inline-config`: an `eslint-disable`
 * comment cannot excuse a site. An exception is a path in `ignores` below,
 * with its reason, where a reviewer sees it.
 *
 * Key components:
 * - ESCAPE_PATTERN: what a pattern may not name.
 * - The config: the rule over every package's sources and scripts.
 *
 * Typical usage:
 * ```sh
 * npx eslint --no-inline-config --config eslint.escapes.config.mjs "packages/*\/src/**\/*.ts"
 * ```
 *
 * Dependencies: typescript-eslint's parser.
 *
 * @module
 */
import tseslint from 'typescript-eslint';

/**
 * What a pattern may not name, as an esquery regular expression over a
 * regex literal's source or a string's cooked value: ESC and the C1 CSI,
 * spelled as escapes or written raw.
 */
const ESCAPE_PATTERN =
  '/\\\\x1b|\\\\u001b|\\\\u\\{1b\\}|\\\\033|\\\\x9b|\\\\u009b|\\x1b|\\x9b/i';

const MESSAGE =
  'Terminal escapes are read by menu\'s grammar only (packages/menu/src/ansi/): use ansi_strip, ansi_width, ansi_present, AnsiPlainStream or AnsiTokenizer from @fnndsc/menu.';

export default [
  {
    files: ['packages/*/src/**/*.ts', 'apps/*/src/**/*.ts', 'packages/*/scripts/**/*.mjs', 'apps/*/scripts/**/*.mjs'],
    ignores: [
      // The grammar itself.
      'packages/menu/src/ansi/**',
      // features/dag/refusal.ts still holds its SGR pattern: the S-d disposal work owns features/dag while it is in
      // flight, and this site moves to ansi_strip after it lands. Remove this line then.
      'apps/argus/src/features/dag/refusal.ts',
    ],
    languageOptions: { parser: tseslint.parser },
    rules: {
      'no-restricted-syntax': ['error',
        { selector: `Literal[regex.pattern=${ESCAPE_PATTERN}]`, message: MESSAGE },
        { selector: `NewExpression[callee.name='RegExp'] > Literal[value=${ESCAPE_PATTERN}]`, message: MESSAGE },
        { selector: `CallExpression[callee.name='RegExp'] > Literal[value=${ESCAPE_PATTERN}]`, message: MESSAGE },
        { selector: `NewExpression[callee.name='RegExp'] TemplateElement[value.cooked=${ESCAPE_PATTERN}]`, message: MESSAGE },
        { selector: `CallExpression[callee.name='RegExp'] TemplateElement[value.cooked=${ESCAPE_PATTERN}]`, message: MESSAGE },
      ],
      'no-restricted-imports': ['error', {
        paths: ['strip-ansi', 'ansi-regex', 'string-width', 'ansi-escapes'].map((name) => ({ name, message: MESSAGE })),
      }],
    },
  },
];
