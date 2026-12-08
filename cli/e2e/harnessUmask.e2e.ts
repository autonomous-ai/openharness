/**
 * The harness under a permissive umask: a daemon it starts still has its state. The daemon refuses a state folder
 * another account could write to (lib/secureState.ts `secureStateDirectory`) and runs in safe mode, and the harness made
 * its folders with the process umask, so under Ubuntu's default umask 0002 the data folder was 0775 and the registry
 * logged "unsafe state directory" (#4878, the Ubuntu VM). macOS's default umask is 022, so this test sets 0002 itself;
 * the daemon inherits it too.
 */
import { mkdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect, it, onTestFailed } from 'vitest'
import { LocalClient } from './harness/client.js'
import { IsolatedDaemon } from './harness/daemon.js'

let daemon: IsolatedDaemon | undefined
let umask: number | undefined
afterEach(async () => {
  // Before the close: a close that throws must not leave the rest of this worker under umask 0002.
  if (umask !== undefined) process.umask(umask)
  umask = undefined
  await daemon?.close()
  daemon = undefined
})

it('starts a daemon with private state folders and a working registry under umask 0002', async () => {
  umask = process.umask(0o002)
  const d = await IsolatedDaemon.create()
  daemon = d
  onTestFailed(() => console.log(d.log().split('\n').slice(-100).join('\n')))
  const env = d.env
  for (const dir of [env.ADAPTER_DATA_DIR!, env.ADAPTER_RUNTIME_DIR!, env.HARNESS_AUTH_DIR!, env.DSH_DIR!]) {
    expect((statSync(dir).mode & 0o777).toString(8), dir).toBe('700')
  }
  await d.start()
  const client = await LocalClient.connect(d)
  const cwd = join(d.projectsDir, 'umask')
  mkdirSync(cwd, { recursive: true })
  const created = await client.request('agent_create', { engine: 'codex', cwd, bypassPermission: true }, 60_000)
  client.close()
  expect(created.error, JSON.stringify(created)).toBeUndefined()
  const saved = JSON.parse(readFileSync(join(d.dataDir, 'registry.json'), 'utf8')) as Array<{ agentId: string }>
  expect(saved.map((row) => row.agentId)).toContain(created.agent.id)
  expect(d.log()).not.toContain('unsafe state directory')
})
