// @ts-check
/**
 * Architectural seam lint: `@fnndsc/chrisapi` may only be imported by
 * cumin's adapter module (packages/cumin/src/chrisapi/adapter.ts). Every
 * other module — in cumin and downstream packages alike — goes through the
 * adapter's re-exports and generics, keeping the unsafe chrisapi surface
 * auditable in one file.
 *
 * And chell, a surface, reaches the ChRIS kernel (cumin, salsa) only through
 * brasa: its sources import neither, so a capability chell needs is exposed
 * at brasa first. Its tests and exemplars are not sources and may.
 *
 * Run with: npm run lint:seam
 */
import tseslint from 'typescript-eslint';

const RESTRICTED_MESSAGE =
  'Import @fnndsc/chrisapi only via packages/cumin/src/chrisapi/adapter.ts (the single seam).';

const KERNEL_MESSAGE =
  'chell reaches the ChRIS kernel through @fnndsc/brasa: expose what it needs there, never import cumin or salsa.';

export default [
  {
    files: ['packages/*/src/**/*.ts', 'apps/*/src/**/*.ts'],
    ignores: ['packages/cumin/src/chrisapi/adapter.ts'],
    languageOptions: { parser: tseslint.parser },
    rules: {
      'no-restricted-imports': ['error', {
        paths: [{ name: '@fnndsc/chrisapi', message: RESTRICTED_MESSAGE }],
      }],
      'no-restricted-syntax': ['error', {
        selector: 'ImportExpression > Literal[value="@fnndsc/chrisapi"]',
        message: RESTRICTED_MESSAGE,
      }],
    },
  },
  {
    // A later block's rule replaces an earlier one's for the files both match, so this one holds both seams.
    files: ['packages/chell/src/**/*.ts'],
    languageOptions: { parser: tseslint.parser },
    rules: {
      'no-restricted-imports': ['error', {
        paths: [{ name: '@fnndsc/chrisapi', message: RESTRICTED_MESSAGE }],
        patterns: [{ group: ['@fnndsc/cumin', '@fnndsc/cumin/*', '@fnndsc/salsa', '@fnndsc/salsa/*'], message: KERNEL_MESSAGE }],
      }],
      'no-restricted-syntax': ['error', {
        selector: 'ImportExpression > Literal[value=/^@fnndsc\\/(chrisapi|cumin|salsa)(\\/|$)/]',
        message: KERNEL_MESSAGE,
      }, {
        // A type named through `import('…')`, which no import statement carries.
        selector: 'TSImportType Literal[value=/^@fnndsc\\/(chrisapi|cumin|salsa)(\\/|$)/]',
        message: KERNEL_MESSAGE,
      }],
    },
  },
];
