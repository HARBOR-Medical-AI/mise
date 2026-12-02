const { coverageThreshold_read } = require('../../scripts/lib/coverageThreshold.cjs');

module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/tests'],
  testMatch: ['**/?(*.)+(spec|test).[jt]s?(x)'],
  moduleFileExtensions: ['ts', 'tsx', 'js', 'jsx', 'json', 'node'],
  transform: {
    '^.+\.(ts|tsx)$': ['ts-jest', { useESM: true }],
  },
  extensionsToTreatAsEsm: ['.ts'],
  moduleNameMapper: {
    '^(\.{1,2}/.*)\.js$': '$1', // Handle ESM imports in tests
    // Jest's CJS export scanner cannot digest the built brasa barrel; suites
    // that need real brasa code get it through the stub (which re-exports
    // the brain renderer from source), and wholesale mocks still win.
    '^@fnndsc/brasa$': '<rootDir>/tests/stubs/brasa.ts',
  },
  // Excluded from coverage: barrels, REPL loop, prompt rendering and boot
  // glue. The parse/dispatch logic lives in core/dispatch.ts and is covered.
  collectCoverageFrom: [
    '<rootDir>/src/**/*.ts',
    '!<rootDir>/src/index.ts',
    '!<rootDir>/src/**/*.d.ts',
    '!<rootDir>/src/chell.ts', // re-export barrel
    '!<rootDir>/src/core/repl.ts', // REPL loop
    '!<rootDir>/src/core/boot.ts', // connection + REPL startup glue
    '!<rootDir>/src/core/prompt/**', // prompt render (index/themes/utils)
    '!<rootDir>/src/config/settings.ts', // config file load/save I/O glue
    '!<rootDir>/src/daemon/launch.ts', // daemon startup glue
    '!<rootDir>/src/lib/logo.ts', // terminal render
    '!<rootDir>/src/lib/spinner.ts', // terminal render
    '!<rootDir>/src/lib/bootsequence.ts', // boot shim
    '!<rootDir>/src/core/bootFlags.ts', // boot shim
    '!<rootDir>/src/core/cli.ts' // boot shim
  ],
  coveragePathIgnorePatterns: [
    '/node_modules/',
    '/dist/'
  ],
  coverageProvider: 'babel',
  // Minimum coverage enforced by CI; raise as coverage improves. Rebaselined
  // when the engine was lifted into brasa, leaving chell the surface only.
  // The floors are in scripts/ratchet-baseline.json, held to the base by scripts/coverage-thresholds.mjs: they rise, never fall.
  coverageThreshold: coverageThreshold_read('packages/chell'),
};