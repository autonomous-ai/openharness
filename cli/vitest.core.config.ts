import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'
import { coreGate } from './src/testing/coreGate.js'
import { CoreGateReporter } from './src/testing/coreGateReporter.js'
import { assertCoreSpecsCurrent } from './src/testing/coreSpecs.js'
import { HangWatch } from './src/testing/coreGateHangWatch.js'
import base from './vitest.config.js'

const cliDir = fileURLToPath(new URL('.', import.meta.url))
const { specs, files, thresholds, baseline } = coreGate(cliDir)

/** Every file the daemon core's process loads (src/architecture.coreFiles.txt), with the specs that guard them
 *  (src/architecture.coreSpecs.txt): the core's modules (cli/src/core) and the services on its boundary
 *  (cli/src/services) at 100% in every file, as are the other listed files but those in coverage-baseline.core.json,
 *  which the gate's reporter, not a threshold, holds to their uncovered counts (#4903). There is no global threshold: vitest holds every measured
 *  file to it, baselined ones too, so a percentage would fail them; each 100% is a per-file threshold on a glob. */
export default defineConfig({
  // A stale spec list stops the gate as vitest starts, with only the fix's message: a global setup's throw came last,
  // after vitest's coverage of no specs, some 3,200 lines. A hook, not a call as this file loads: coreGate.spec.ts and
  // coreGateReporter.spec.ts import it, and each paid the check's parse of every spec, some 3 s (#5200).
  plugins: [{ name: 'core-specs-current', config: () => assertCoreSpecsCurrent(join(cliDir, 'src')) }],
  test: {
    ...base.test,
    include: ['src/core/**/*.spec.ts', 'src/services/**/*.spec.ts', ...specs],
    // `default` stays: its summary is the passed count a receipt reads. The gate's reporter writes only in onCoverage,
    // which vitest calls before that summary, whatever the order here. HangWatch ends a run that stopped making
    // progress: a spec blocked in spawnSync held this gate 9 h, as a blocked worker stops vitest's own timers (#5251).
    reporters: ['default', new CoreGateReporter(baseline, cliDir), new HangWatch()],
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
