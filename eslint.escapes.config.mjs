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
 * expression that names ESC or a C1 control that opens or ends a sequence
 * (as an escape, `\x1b` `\u001b` `\u{1b}` `\033` `\x9b` `\u009d`, or as
 * the raw byte), a `RegExp` built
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
 * - The config: the rule over every package's sources, scripts and tests.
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
 * regex literal's source or a string's cooked value: ESC and the C1 controls
 * that open or end a sequence (CSI 0x9B, OSC 0x9D, DCS 0x90, SOS 0x98, PM
 * 0x9E, APC 0x9F, ST 0x9C), spelled as escapes (`\x9d`, `\u009d`,
 * `\u{9d}`) or written raw. A C1 escape that ends a range (`\u007f-\u009f`,
 * a class refusing every control) is a name check, not a reading, and passes.
 */
const ESCAPE_PATTERN =
  '/\\\\x1b|\\\\u001b|\\\\u\\{1b\\}|\\\\033|(?<!-)\\\\x9[08b-f]|(?<!-)\\\\u009[08b-f]|(?<!-)\\\\u\\{9[08b-f]\\}|\\x1b|[\\x90\\x98\\x9b-\\x9f]/i';

const MESSAGE =
  'Terminal escapes are read by menu\'s grammar only (packages/menu/src/ansi/): use ansi_strip, ansi_width, ansi_present, AnsiPlainStream or AnsiTokenizer from @fnndsc/menu.';

export default [
  {
    files: [
      'packages/*/src/**/*.{ts,mts,cts}', 'apps/*/src/**/*.{ts,mts,cts}', 'packages/*/scripts/**/*.mjs', 'apps/*/scripts/**/*.mjs',
      // A test that reads a terminal's text reads it as the code under test does: by menu's grammar.
      'packages/*/tests/**/*.{ts,mts,cts,mjs}', 'apps/*/tests/**/*.{ts,mts,cts,mjs}',
    ],
    ignores: [
      // The grammar itself.
      'packages/menu/src/ansi/**',
      // The grammar's own test: it sets the grammar against the patterns it replaced, and checks its words hold no ESC.
      'packages/menu/tests/ansiGrammar.test.ts',
      // fond does not depend on menu (menu sits above it).
      'packages/fond/tests/render.test.ts',
      // trek does not depend on menu.
      'packages/trek/tests/trek.test.ts',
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
