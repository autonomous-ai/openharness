import { defineConfig } from 'vitest/config'

export default defineConfig({ test: {
  environment: 'node',
  // The run's temp files in memory where the system has it (vitest.memoryTemp.ts, #5285).
  globalSetup: ['./vitest.memoryTemp.ts'],
  setupFiles: ['./vitest.setup.ts'],
  include: ['src/**/*.spec.ts'],
  maxWorkers: 4,
} })
