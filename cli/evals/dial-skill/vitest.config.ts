import { join } from 'node:path'
import { configDefaults, defineConfig } from 'vitest/config'

const CLI = join(import.meta.dirname, '..', '..')

// Kept apart from cli/vitest.config.ts (src/** only), so npm test and CI never run the eval's tests.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['evals/dial-skill/**/*.spec.ts'],
    // They start a real Codex (vitest.real.config.ts).
    exclude: [...configDefaults.exclude, '**/*.real.spec.ts'],
    // The CLI's own throwaway home, run folder and profile check, by path: the relayed family renders its deliveries
    // through src/messages/model.ts, which loads config/env.ts (by messageLines and lib/unreachable), whose isolation
    // guard refuses a run with the person's real home. So every kit spec gets a throwaway home (cli/AGENTS.md rule 6).
    globalSetup: [join(CLI, 'src', '__fixtures__', 'vitestRun.ts'), join(CLI, 'src', 'testing', 'realProfile.ts')],
    setupFiles: [join(CLI, 'vitest.tmpdir.ts'), join(CLI, 'vitest.setup.ts')],
    // Stage tests run git and child processes; the same 30 s as cli/vitest.config.ts.
    testTimeout: 30_000,
  },
})
