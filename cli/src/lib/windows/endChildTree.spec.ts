// A child's whole tree ended on Windows, run on any OS: the process table is the spec's, and every end is recorded, by
// pid or through the child's own handle; nothing is ended on this computer.
import { ChildProcess } from 'node:child_process'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { ProcessRow } from '../processTable.js'
import { endChildTree } from './endChildTree.js'
import { windowsProcessRows } from './processTable.js'

vi.mock('./processTable.js', async (original) => ({
  ...await original<typeof import('./processTable.js')>(), windowsProcessRows: vi.fn(async () => null),
}))

afterEach(() => { vi.mocked(windowsProcessRows).mockReset() })

// Never this process's pid, which a tree end leaves alone: the runner's pid can be any number.
const ROOT = process.pid + 1
const BELOW = process.pid + 2
const row = (pid: number, parentPid: number, started: number): ProcessRow =>
  ({ pid, parentPid, executable: 'x.exe', startMarker: `w:${started}`, args: '' })
const TABLE = [row(ROOT, 100, 1000), row(BELOW, ROOT, 2000)]

/** A child at [pid] that runs until the spec says it exited, and the ends of a tree end of it, in order. */
function child(pid: number | undefined) {
  const ended: string[] = []
  const it = new ChildProcess()
  Object.assign(it, { pid })
  vi.spyOn(it, 'kill').mockImplementation((signal) => { ended.push(`child ${String(signal)}`); return true })
  const byPid = vi.spyOn(process, 'kill').mockImplementation((pid) => { ended.push(`pid ${pid}`); return true })
  onTestFinished(() => { byPid.mockRestore() })
  return { child: it, ended }
}

describe('endChildTree', () => {
  it('ends what the child started by pid, then the child through its own handle, never by its pid', async () => {
    const { child: running, ended } = child(ROOT)
    vi.mocked(windowsProcessRows).mockResolvedValueOnce(TABLE)
    expect(await endChildTree(running)).toBe('sent')
    expect(ended).toEqual([`pid ${BELOW}`, 'child SIGKILL'])
  })

  // Once Node has seen it exit, its pid, and the parent pid of what it started, can be another's.
  it('a child that exits while the table is read: the rows are not used, the child alone is ended, by its handle', async () => {
    const { child: exiting, ended } = child(ROOT)
    vi.mocked(windowsProcessRows).mockImplementationOnce(async () => {
      Object.assign(exiting, { exitCode: 1 })
      return TABLE
    })
    await endChildTree(exiting)
    expect(ended).toEqual(['child SIGKILL'])
  })

  it.each([
    ['exited', { exitCode: 0 }],
    ['ended by a signal', { signalCode: 'SIGTERM' }],
  ])('a child that has %s: nothing is read or ended', async (_, state) => {
    const { child: gone, ended } = child(ROOT)
    Object.assign(gone, state)
    expect(await endChildTree(gone)).toBe('gone')
    expect(windowsProcessRows).not.toHaveBeenCalled()
    expect(ended).toEqual([])
  })

  it('a child that never started (no pid): nothing is read or ended', async () => {
    const { child: never, ended } = child(undefined)
    expect(await endChildTree(never)).toBe('gone')
    expect(windowsProcessRows).not.toHaveBeenCalled()
    expect(ended).toEqual([])
  })
})
