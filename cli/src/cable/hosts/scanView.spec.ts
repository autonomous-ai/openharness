// What one look of the open scan asks this computer (scanView.ts): one process list for every question it can answer.
import { describe, expect, it } from 'vitest'
import type { ProcessView, RunningProcess } from '../../lib/sessionSearch/externals/types.js'
import { scanViews } from './scanView.js'

const row = (over: Partial<RunningProcess>): RunningProcess => ({ pid: 1, ppid: 0, executable: 'zsh', args: 'zsh', ...over })

function rig(lists: RunningProcess[][]) {
  const asked: string[] = []
  const told: Array<Promise<readonly RunningProcess[]>> = []
  const view = (): ProcessView => {
    const list = Promise.resolve(lists.shift() ?? [])
    return {
      list: () => list, alive: () => true, openFiles: async () => new Map(), cwds: async () => new Map(),
      openFilesOf: async (commands) => { asked.push(`files ${commands}`); return new Map([[7, ['/r']]]) },
    }
  }
  const scan = scanViews({ view, ttys: async (pids) => { asked.push(`ttys ${pids}`); return new Map(pids.map((pid) => [pid, `/dev/asked${pid}`])) } },
    (list) => told.push(list))
  return { ...scan, asked, told }
}

describe('a look of the open scan', () => {
  it('tells the process list it read', async () => {
    const r = rig([[row({ pid: 5 })]])
    const list = r.view().list()
    expect(r.told).toEqual([list])
    expect(await list).toEqual([row({ pid: 5 })])
  })

  it('asks for the open files of an engine only while a process names it', async () => {
    const r = rig([[row({ pid: 5 })], [row({ pid: 7, executable: 'Codex' })], [row({ pid: 7, args: 'node /opt/codex/cli.js' })], [row({ pid: 7, commandPath: '/Apps/Codex.app/x' })]])
    expect(await r.view().openFilesOf(['codex', 'Codex'])).toEqual(new Map())
    expect(r.asked).toEqual([])
    for (let i = 0; i < 3; i++) expect(await r.view().openFilesOf(['codex', 'Codex'])).toEqual(new Map([[7, ['/r']]]))
    expect(r.asked).toHaveLength(3)
  })

  it('takes no word of an engine from another account\'s process, whose files it could not list', async () => {
    const r = rig([[row({ pid: 5 }), row({ pid: 7, executable: 'codex', args: 'codex', other: true })]])
    expect(await r.view().openFilesOf(['codex'])).toEqual(new Map())
    expect(r.asked).toEqual([])
  })

  it('asks for the open files when the list could not be read', async () => {
    const r = rig([[]])
    expect(await r.view().openFilesOf(['codex'])).toEqual(new Map([[7, ['/r']]]))
  })

  it('takes each terminal from the list, and asks only for those the list does not say', async () => {
    const r = rig([[row({ pid: 5, tty: 'ttys004' }), row({ pid: 6, tty: null }), row({ pid: 7 })]])
    void r.view().list()
    expect(await r.ttys([5, 6])).toEqual(new Map([[5, '/dev/ttys004'], [6, null]]))
    expect(r.asked).toEqual([])
    expect(await r.ttys([5, 7, 8])).toEqual(new Map([[5, '/dev/ttys004'], [7, '/dev/asked7'], [8, '/dev/asked8']]))
    expect(r.asked).toEqual(['ttys 7,8'])
  })

  it('asks for every terminal before a list was read, and when its read failed', async () => {
    const r = rig([])
    expect(await r.ttys([5])).toEqual(new Map([[5, '/dev/asked5']]))
    const failing = scanViews({ view: () => ({ list: () => Promise.reject(new Error('no ps')) }) as unknown as ProcessView, ttys: async () => new Map([[5, null]]) }, () => {})
    await failing.view().list().catch(() => {})
    expect(await failing.ttys([5])).toEqual(new Map([[5, null]]))
  })
})
