const { coverageThreshold_read } = require('../../scripts/lib/coverageThreshold.cjs');

module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/tests'],
  testMatch: ['**/?(*.)+(spec|test).[jt]s?(x)'],
  moduleFileExtensions: ['ts', 'tsx', 'js', 'jsx', 'json', 'node'],
  transform: {
    '^.+\\.(ts|tsx)$': ['ts-jest', { useESM: true }],
  },
  extensionsToTreatAsEsm: ['.ts'],
  moduleNameMapper: {
    '^(\\.{1,2}/.*)\\.js$': '$1', // Handle ESM imports in tests
  },
  collectCoverageFrom: [
    '<rootDir>/src/**/*.ts',
    '!<rootDir>/src/index.ts', // barrel
    '!<rootDir>/src/**/*.d.ts',
    '!<rootDir>/src/builtins/index.ts', // barrel
    '!<rootDir>/src/core/question.ts', // raw readline stdin prompts
    '!<rootDir>/src/lib/spinner.ts', // terminal render
  ],
  coveragePathIgnorePatterns: ['/node_modules/', '/dist/'],
  coverageProvider: 'babel',
  // Minimum coverage enforced by CI; raise as coverage improves. Baseline set
  // when the engine was lifted out of chell into this package.
  // The floors are in scripts/ratchet-baseline.json, held to the base by scripts/coverage-thresholds.mjs: they rise, never fall.
  coverageThreshold: coverageThreshold_read('packages/brasa'),
};
