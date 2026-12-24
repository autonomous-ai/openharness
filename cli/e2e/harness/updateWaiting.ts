import { renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { CLI_ROOT, type IsolatedDaemon } from './daemon.js'

/** The fake Codex as a newer release is out: it asks whether to update before its session starts, [startDelayMs] after
 *  it is started. */
export function updateWaiting(d: IsolatedDaemon, { startDelayMs }: { startDelayMs?: number } = {}): void {
  const module = pathToFileURL(join(CLI_ROOT, 'e2e', 'harness', 'fakeEngine.mjs')).href
  const wrapper = join(d.root, 'bin', 'codex')
  const config = { ...d.engineConfig, updateAvailable: '0.999.0', ...(startDelayMs ? { startDelayMs } : {}) }
  writeFileSync(`${wrapper}.new`, `#!${process.execPath}\nimport(${JSON.stringify(module)}).then((m) => m.run("codex", ${JSON.stringify(config)}))\n`, { mode: 0o755 })
  renameSync(`${wrapper}.new`, wrapper)
}
