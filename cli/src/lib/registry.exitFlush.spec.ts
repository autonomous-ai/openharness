import { expect, it } from 'vitest'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ownProcessGroup } from './windows/noWindow.js'
import { FOLDER_HELD } from './workspaceCheck.js'

type Row = { agentId: string; cwd: string | null; active: boolean; touchedAt: number; launch?: unknown }
const kept = (rows: Row[]) => rows.map(({ agentId, cwd, active, touchedAt, launch }) => ({ agentId, cwd, active, touchedAt, launch }))

// On Windows a stop of the core waits behind a stat of a network folder whose computer does not answer: Node's exit
// joins the pool thread the stat holds (~43 s), and the master kills the core 2.5 s after its stop. What the core
// stops with must be on disk before that exit, so the registry's last flush has to finish with those threads held.
// No FIFO on Windows.
it.skipIf(process.platform === 'win32')('the registry the core stops with is on disk while the folder check holds its pool threads', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'registry-exit-flush-'))
  const child = fork(fileURLToPath(new URL('./__fixtures__/registryExitFlush.ts', import.meta.url)), [directory], {
    ...ownProcessGroup(), execArgv: ['--import', fileURLToPath(new URL('../../node_modules/tsx/dist/loader.mjs', import.meta.url))],
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    // The daemon runs on Node's default pool; an inherited size would change how many threads are left.
    env: { ...process.env, ADAPTER_DATA_DIR: directory, UV_THREADPOOL_SIZE: '4' },
  })
  let diagnostic = ''
  child.stderr?.on('data', (chunk) => { diagnostic = (diagnostic + String(chunk)).slice(-4_096) })
  const said: unknown[] = []
  const exited = once(child, 'exit')
  const bound = AbortSignal.timeout(15_000)
  try {
    // Its exit is held by the same threads, here as on Windows: it is killed after, as the master kills the core.
    await new Promise<void>((resolve, reject) => {
      child.on('message', (message) => { said.push(message); if (message === 'flushed') resolve() })
      void exited.then(([code, signal]) => reject(new Error(`exited (${code ?? signal}) before its flush: ${diagnostic}`)))
      bound.addEventListener('abort', () => reject(new Error(`no flush in 15 s: ${said.length} messages, ${diagnostic}`)))
    })
    const [{ memory }] = said as [{ memory: Row[] }]
    expect(memory.map((row) => row.launch)).toEqual(Array(3).fill({ state: 'held', service: 'folder', detail: FOLDER_HELD }))
    expect(kept(JSON.parse(readFileSync(join(directory, 'registry.json'), 'utf8')))).toEqual(kept(memory))
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await exited
    rmSync(directory, { recursive: true, force: true })
  }
}, 20_000)
