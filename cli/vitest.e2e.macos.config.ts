import { defineConfig } from 'vitest/config'
import config from './vitest.e2e.config.js'

/**
 * The e2e files that run their tests only on macOS, as cli-e2e.yml's macOS job runs them, with the e2e suite's
 * timeouts and setup: every other job runs the suite on Linux, where these skip. src/testing/e2eOsCoverage.spec.ts
 * guards the list: a file kept off Linux is here, in vitest.e2e.windows.config.ts, or named in its REASONS.
 *
 * Spread, not `mergeConfig`, which would add these files to the suite's `include` rather than replace it.
 */
export const MACOS_E2E_FILES = [
  'e2e/sandbox.e2e.ts',
  'e2e/deviceCmux.e2e.ts',
  'e2e/dialTerminalFollow.e2e.ts',
  'e2e/dialTerminalVoice.e2e.ts',
  'e2e/dialTmuxTerminal.e2e.ts',
  'e2e/dialVscodeFollow.e2e.ts',
  'e2e/identityHoldVisible.e2e.ts',
  'e2e/deviceCodex.e2e.ts',
  // Whole though over 3 minutes: three of its other tests check the bring (open -b) on macOS only.
  'e2e/dialAppFilter.e2e.ts',
  // On GitHub's own Mac alone: it writes the general clipboard, which is a person's on any other.
  'e2e/pictureClipboardMac.e2e.ts',
]

export default defineConfig({ ...config, test: { ...config.test, include: MACOS_E2E_FILES } })
