// Integration tests against a real Postgres (docker-compose.yml), in their own database: clinic_notify_test.
// Test files share that database and truncate tables between tests, so they run one at a time.

/** @type {import('jest').Config} */
module.exports = {
  testEnvironment: 'node',
  roots: ['<rootDir>/tests'],
  transform: {
    // 151002: ts-jest's notice about module "node16"; harmless here since everything compiles to CommonJS
    '^.+\\.ts$': ['ts-jest', { diagnostics: { ignoreCodes: [151002] } }],
  },
  setupFiles: ['<rootDir>/tests/setup/env.ts'],
  globalSetup: '<rootDir>/tests/setup/globalSetup.ts',
  maxWorkers: 1,
};
