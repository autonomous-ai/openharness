/**
 * local-stack-peer.ts's ready line names the daemon's socket, which Desktop's local_stack_e2e_test.dart dials (#4997): the
 * daemon's TCP port wants its local credential since audit H1 (#4989). Each test passes its platform, so all run anywhere.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { writeDaemonRecord } from '../lib/daemonRecord.js'
import { stackReadyLine, type StackReady } from './stackReadyLine.js'

const cliPort = 41234
// localPort: the port the daemon bound, not the one it was configured with.
const ready: StackReady = { machineId: 'machine-1', workspace: '/work/project', localPort: 50000, remotePort: 50001, controlPort: 50002, logs: '/work/logs' }

const folders: string[] = []
afterEach(() => { for (const data of folders.splice(0)) rmSync(data, { recursive: true, force: true }) })

function folder(): string {
  const data = mkdtempSync(join(tmpdir(), 'hrl-'))
  folders.push(data)
  return data
}

describe('stackReadyLine', () => {
  it("gives the daemon's socket in its data folder", () => {
    const data = folder()
    expect(JSON.parse(stackReadyLine(ready, data, cliPort, 'darwin'))).toEqual({ ...ready, daemonSocket: join(data, `daemon-${cliPort}.sock`) })
  })

  it("names the configured port's socket, not the port the daemon bound", () => {
    const { daemonSocket } = JSON.parse(stackReadyLine(ready, folder(), cliPort, 'darwin')) as { daemonSocket: string }
    expect(daemonSocket).not.toContain('50000')
  })

  it('on Windows, gives the pipe the daemon recorded', () => {
    const data = folder()
    const pipe = '\\\\.\\pipe\\harness-' + 'a'.repeat(32)
    writeDaemonRecord(data, cliPort, 50000, { pipe, pid: 4321 })
    const { daemonSocket } = JSON.parse(stackReadyLine(ready, data, cliPort, 'win32')) as { daemonSocket: string }
    expect(daemonSocket).toBe(pipe)
  })

  it('a daemon with nothing to dial is said, not printed as null', () => {
    const data = folder()
    expect(() => stackReadyLine(ready, data, cliPort, 'win32')).toThrow(`The daemon of ${data} on port ${cliPort} has no socket or pipe to dial.`)
  })
})
