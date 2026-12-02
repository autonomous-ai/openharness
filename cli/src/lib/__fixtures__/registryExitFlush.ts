// The core's last steps (core/main.ts `shutdown`: the registry's exiting flush, then process.exit) with pool threads
// held as a stat of a network folder whose computer does not answer holds them: as many as the folder check lets run.
import { execFileSync } from 'node:child_process'
import { open, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { SLOTS } from '../folderCheck.js'
import { registry } from '../registry.js'
import { FOLDER_HELD } from '../workspaceCheck.js'

const [directory] = process.argv.slice(2) as [string]
const send = (message: unknown) => new Promise<void>((resolve, reject) => process.send!(message, (error: Error | null) => error ? reject(error) : resolve()))

registry.load()
const ids = [1, 2, 3].map((n) => `dead-share-${n}`)
for (const [i, agentId] of ids.entries()) {
  await registry.openProcessAgent({ agentId, engine: 'claude', tmuxPane: `%${i}`, cwd: `\\\\192.0.2.${i + 1}\\share\\project`,
    processIdentity: { pid: 101 + i, executable: '/fixture/claude', startMarker: `fixture-${i}` } })
}
await registry.flush()
// An open of a FIFO no one writes to never returns, and keeps its pool thread until the process ends.
for (let n = 0; n < SLOTS; n++) {
  const fifo = join(directory, `held-${n}.fifo`)
  execFileSync('mkfifo', [fifo])
  void open(fifo, 'r')
}
// The pool takes work in order: once this stat is back, every open before it is on a thread of its own.
await stat(directory)
for (const agentId of ids) registry.setLaunch(agentId, { state: 'held', service: 'folder', detail: FOLDER_HELD })
await send({ memory: registry.list() })
await registry.flush({ exiting: true })
await send('flushed')
// Held by the threads above, as the core's is on Windows, until the parent kills it.
process.exit(0)
