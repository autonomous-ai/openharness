/**
 * The unit suite sizes its workers to half the machine's cores (suiteWorkers.ts): the other half is for the shells, hooks
 * and tmux helpers its tests start.
 */
import { fileURLToPath } from 'node:url'
import { afterEach, expect, it, vi } from 'vitest'
import { resolveConfig } from 'vitest/node'
import { suiteWorkers } from './suiteWorkers.js'

afterEach(() => { vi.unstubAllEnvs() })

it('takes half the machine\'s cores, and never less than one worker', () => {
  vi.stubEnv('HARNESS_TEST_WORKERS', '')                     // the shared machine's own bound, if this run has one
  expect(suiteWorkers(16)).toBe(8)
  expect(suiteWorkers(5)).toBe(2)
  expect(suiteWorkers(1)).toBe(1)
})

// A machine several agents share keeps every run to one bound (docs/joining.md, Limits): HARNESS_TEST_WORKERS lowers the
// count, never raises it, and anything but a whole number of workers leaves the machine's own count.
it('keeps to a shared machine\'s bound, never above half the cores', () => {
  vi.stubEnv('HARNESS_TEST_WORKERS', '4')
  expect(suiteWorkers(24)).toBe(4)
  expect(suiteWorkers(6)).toBe(3)
  for (const ignored of ['', '0', '-1', 'x', '2.5', ' 4', '4x', '1e1']) {
    vi.stubEnv('HARNESS_TEST_WORKERS', ignored)
    expect(suiteWorkers(24), JSON.stringify(ignored)).toBe(12)
  }
})

// The suite's own config (cli/vitest.config.ts), as Vitest reads it.
it('sizes the unit suite by its config, which asks for these workers', async () => {
  // Vitest's own variable would override the config's answer.
  vi.stubEnv('VITEST_MAX_WORKERS', '')
  const config = await resolveConfig({ root: fileURLToPath(new URL('../..', import.meta.url)), config: 'vitest.config.ts' })
  expect(config.vitestConfig.maxWorkers).toBe(suiteWorkers())
})

// Every gate `scripts/local-checks.py --run` starts builds on that config (vitest.core.config.ts and the rest), and
// inherits the bound from --run's environment.
it('sizes the unit suite to the bound under it', async () => {
  vi.stubEnv('VITEST_MAX_WORKERS', '')
  vi.stubEnv('HARNESS_TEST_WORKERS', '1')
  const config = await resolveConfig({ root: fileURLToPath(new URL('../..', import.meta.url)), config: 'vitest.config.ts' })
  expect(config.vitestConfig.maxWorkers).toBe(1)
})
