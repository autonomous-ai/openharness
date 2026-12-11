import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'
import { coreGate } from './src/testing/coreGate.js'
import { CoreGateReporter } from './src/testing/coreGateReporter.js'
import base from './vitest.config.js'

const cliDir = fileURLToPath(new URL('.', import.meta.url))
const { specs, files, thresholds, baseline } = coreGate(cliDir)

/** Every file the daemon core's process loads (src/architecture.coreFiles.txt), with the specs that guard them
 *  (src/architecture.coreSpecs.txt): the core's modules (cli/src/core) and the services on its boundary
 *  (cli/src/services) at 100% in every file, as are the other listed files but those in coverage-baseline.core.json,
 *  which the gate's reporter, not a threshold, holds to their uncovered counts (#4903). There is no global threshold: vitest holds every measured
 *  file to it, baselined ones too, so a percentage would fail them; each 100% is a per-file threshold on a glob. */
export default defineConfig({
  test: {
    ...base.test,
    // First, so a stale spec list fails the run before the others set anything up.
    globalSetup: ['./src/testing/coreSpecsCurrent.ts', ...[base.test?.globalSetup ?? []].flat()],
    include: ['src/core/**/*.spec.ts', 'src/services/**/*.spec.ts', ...specs],
    // `default` stays: its summary is the passed count a receipt reads. The gate's reporter writes only in onCoverage,
    // which vitest calls before that summary, whatever the order here.
    reporters: ['default', new CoreGateReporter(baseline, cliDir)],
    coverage: {
      enabled: true,
      provider: 'v8',
      // Baselined files too: the gate needs their counts measured.
      include: ['src/core/**/*.ts', 'src/services/**/*.ts', ...files],
      // core/main.ts is the composition root: wiring only. src/architecture.spec.ts checks its import
      // boundaries; the end-to-end suite runs it as `harness __run`, which no unit test loads.
      exclude: ['src/**/*.spec.ts', 'src/**/*.test.ts', 'src/core/main.ts'],
      reporter: ['text', 'json-summary'],
      reportsDirectory: 'coverage/core',
      thresholds: { perFile: true, ...thresholds },
    },
  },
})
