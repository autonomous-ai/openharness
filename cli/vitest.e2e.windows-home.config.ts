import { defineConfig } from 'vitest/config'

/**
 * A harness brought back in another home on Windows (e2e/restartHomeWindows.e2e.ts), alone: vitest.e2e.windows.config.ts's
 * settings, for a check run by hand. Run with `E2E_BUNDLE=1` and `HARNESS_PTY_BIN` naming a harness-pty.exe.
 */
export default defineConfig({
  test: {
    environment: 'node',
    setupFiles: ['./vitest.setup.ts', './e2e/harness/artifactsSetup.ts'],
    globalSetup: ['./e2e/harness/bundle.ts', './src/testing/realProfile.ts'],
    include: ['e2e/restartHomeWindows.e2e.ts'],
    testTimeout: 180_000,
    hookTimeout: 180_000,
    fileParallelism: false,
    maxWorkers: 1,
    pool: 'forks',
  },
})
