import { defineConfig } from 'vitest/config'

// The specs that start a real Codex, on a stub: run by hand, one at a time, so two never share this Mac.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['evals/dial-skill/**/*.real.spec.ts'],
    fileParallelism: false,
    // A check makes up to 80 short Codex runs, a second or two each.
    testTimeout: 300_000,
  },
})
