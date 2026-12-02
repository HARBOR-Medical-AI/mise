const { coverageThreshold_read } = require('../../scripts/lib/coverageThreshold.cjs');

module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/tests'],
  // Every suite's session has stratus's argument kinds, as the backend registers them.
  setupFilesAfterEnv: ['<rootDir>/tests/support/kinds.ts'],
  testMatch: ['**/?(*.)+(spec|test).[jt]s?(x)'],
  moduleFileExtensions: ['ts', 'tsx', 'js', 'jsx', 'json', 'node'],
  transform: {
    '^.+\\.(ts|tsx)$': ['ts-jest', { useESM: true }],
  },
  extensionsToTreatAsEsm: ['.ts'],
  moduleNameMapper: {
    '^(\\.{1,2}/.*)\\.js$': '$1',
  },
  collectCoverageFrom: [
    '<rootDir>/src/**/*.ts',
    '!<rootDir>/src/index.ts',
    '!<rootDir>/src/**/*.d.ts',
    '!<rootDir>/src/stratus.ts',
    '!<rootDir>/src/cloud/oci/api.ts',
    '!<rootDir>/src/cloud/oci/resourceApi.ts',
    '!<rootDir>/src/cloud/oci/rmApi.ts',
    '!<rootDir>/src/cloud/oci/keepApi.ts',
    '!<rootDir>/src/kube/kubeHttp.ts',
  ],
  coveragePathIgnorePatterns: ['/node_modules/', '/dist/'],
  coverageProvider: 'babel',
  // The floors are in scripts/ratchet-baseline.json, held to the base by scripts/coverage-thresholds.mjs: they rise, never fall.
  coverageThreshold: coverageThreshold_read('packages/stratus'),
};
