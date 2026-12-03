import { coverageThreshold_read } from '../../scripts/lib/coverageThreshold.cjs';

export default {
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/tests'],
  testMatch: ['**/?(*.)+(spec|test).[jt]s?(x)'],
  moduleFileExtensions: ['ts', 'tsx', 'js', 'jsx', 'json', 'node'],
  transform: {
    '^.+\\.(ts|tsx)$': ['ts-jest', { tsconfig: { module: 'CommonJS' } }],
  },
  moduleNameMapper: {
    '^(\\.{1,2}/.*)\\.js$': '$1',
    '^chalk$': '<rootDir>/__mocks__/chalk.js',
    // menu ships ESM only; this CommonJS run reads its sources (the escape grammar's ansi_width).
    '^@fnndsc/menu$': '<rootDir>/../menu/src/index.ts',
  },
  // Excluded from coverage: barrels (re-exports) and the CLI entry point.
  // screen.ts is kept — its table formatting is assertable.
  collectCoverageFrom: [
    '<rootDir>/src/**/*.ts',
    '!<rootDir>/src/index.ts',
    '!<rootDir>/src/**/*.d.ts',
    '!<rootDir>/src/run.ts', // commander bootstrap entry
    '!<rootDir>/src/utils.ts', // barrel
    '!<rootDir>/src/models/listing.ts', // barrel
  ],
  coveragePathIgnorePatterns: ['/node_modules/', '/dist/'],
  coverageProvider: 'babel',
  // Minimum coverage enforced by CI; raise as coverage improves.
  // The floors are in scripts/ratchet-baseline.json, held to the base by scripts/coverage-thresholds.mjs: they rise, never fall.
  coverageThreshold: coverageThreshold_read('packages/chili'),
};
