import { configDefaults, defineConfig, mergeConfig } from 'vitest/config'
import { DIAL_HOST_FILES } from './e2e/harness/dialHosts.js'
import config from './vitest.e2e.config.js'
import { createDurationSequencer, E2E_HINT_PATH, readTimingHintsFile } from './src/__fixtures__/ciTestSequencer.js'

/**
 * The end-to-end suite as CI runs it (.github/workflows/cli-e2e.yml): the same files, timeouts and
 * one-file-at-a-time default as `vitest.e2e.config.ts`, split into shards by the timing hints in
 * `ci-e2e-durations.json`. Vitest's own `--shard` splits by file count, and the files here run from
 * under a second to twenty minutes: by count, one runner could draw the four longest.
 * `--config vitest.e2e.ci.config.ts --shard=N/16` reproduces a CI shard's files locally.
 *
 * Left out: the agent browser on real Podman, which builds the browser's image (minutes, Chrome and
 * all) and runs only when asked, in its own job (`agent_browser_podman`); Codex hook trust, whose own workflow
 * (codex-hook-trust.yml) builds an image and runs real Codex with no network; the kept pictures proof, which runs real
 * Claude Code and Codex in containers with no network, by hand (e2e/keptPictures/run.sh); and the dial's hosts, which
 * need herdr, WezTerm, Zellij and desktops installed and run in their own job (`e2e (dial hosts)`,
 * vitest.e2e.dialHosts.config.ts).
 */
export default mergeConfig(config, defineConfig({
  test: {
    exclude: [
      ...configDefaults.exclude, 'e2e/agentBrowserPodman.e2e.ts', 'e2e/codexHookTrust.e2e.ts', 'e2e/keptPictures.e2e.ts', ...DIAL_HOST_FILES,
    ],
    sequence: { sequencer: createDurationSequencer(readTimingHintsFile('ci-e2e-durations.json', E2E_HINT_PATH)) },
  },
}))
