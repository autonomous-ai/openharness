import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProcessRow } from './processTable.js'
import type { TerminalBackend } from './terminalBackend.js'
import type { TerminalRootObservation } from './terminalTypes.js'

/**
 * A daemon at rest has no pane. Every discovery pass (every 5 s) still read the whole machine's
 * process table and walked PATH for every engine's command, which was most of an idle core's CPU
 * (#3880, profiled 2026-11-10). With no pane neither can find anything, so neither is read.
 */

const processRows = vi.hoisted(() => vi.fn())
const agentCommandOwnershipSnapshotAsync = vi.hoisted(() => vi.fn())
const engineProcessMatchScore = vi.hoisted(() => vi.fn())
const probeProfileHome = vi.hoisted(() => vi.fn())
const probeHermesHome = vi.hoisted(() => vi.fn())
const probeHermesSandbox = vi.hoisted(() => vi.fn())

// The row's pid is made up: the real image probe would read whatever process has it on the machine running the spec
// (#4985). It stands in with what that gave for a pid no process has: no image.
vi.mock('./processTable.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./processTable.js')>()
  engineProcessMatchScore.mockImplementation(actual.engineProcessMatchScore)
  return { ...actual, processRows, engineProcessMatchScore, enrichProcessRows: vi.fn(async (rows: unknown) => rows) }
})
// A pane's engine process here is a fixture row: no process to read a profile, store or namespace of.
vi.mock('../engines/discoveries.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../engines/discoveries.js')>(), probeProfileHome,
}))
vi.mock('../engines/identities.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../engines/identities.js')>(), probeHermesHome, probeHermesSandbox,
}))
vi.mock('./engineBin.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./engineBin.js')>()
  agentCommandOwnershipSnapshotAsync.mockImplementation(actual.agentCommandOwnershipSnapshotAsync)
  return { ...actual, agentCommandOwnershipSnapshotAsync }
})

const { probeTerminalAgents } = await import('./terminalAgentDiscovery.js')

const START = 'Sat Aug 15 10:00:00 2026'
const row = (pid: number, parentPid: number, executable: string): ProcessRow =>
  ({ pid, parentPid, executable, startMarker: START, args: executable })

const backendWith = (roots: TerminalRootObservation[]): TerminalBackend =>
  ({ name: 'tmux', instanceId: 'tmux', inventory: async () => ({ state: 'available', roots }) }) as unknown as TerminalBackend

beforeEach(async () => {
  probeProfileHome.mockReset().mockResolvedValue(null)
  probeHermesHome.mockReset().mockResolvedValue(null)
  probeHermesSandbox.mockReset().mockResolvedValue(undefined)
  // The pass that sees a pane reads PATH: never the machine's, whose folders decide what engineBin.ts covers.
  vi.stubEnv('PATH', '')
  processRows.mockReset()
  processRows.mockResolvedValue([row(10, 1, 'bash')])
  // A pass that sees no pane, so the next one starts as a daemon at rest does.
  await probeTerminalAgents([backendWith([])], ['tmux'], 999)
  processRows.mockClear()
  agentCommandOwnershipSnapshotAsync.mockClear()
})
afterEach(() => { vi.unstubAllEnvs() })

describe('a discovery pass with no pane', () => {
  it('reads neither the process table nor the engines on PATH, and finds nothing', async () => {
    const probe = await probeTerminalAgents([backendWith([])], ['tmux'], 999)

    expect(probe).toMatchObject({ processTableAvailable: true, agents: [] })
    expect(processRows).not.toHaveBeenCalled()
    expect(agentCommandOwnershipSnapshotAsync).not.toHaveBeenCalled()
  })

  it('still reads the table beside the panes for a pass someone waits on (an engine starting in a pane)', async () => {
    const probe = await probeTerminalAgents([backendWith([])], ['tmux'], 999, new Map([['tmux:%1', 'claude']]))

    expect(probe.processTableAvailable).toBe(true)
    expect(processRows).toHaveBeenCalledTimes(1)
  })

  it('reads both once a pane is there', async () => {
    await probeTerminalAgents([backendWith([{ runtime: { backend: 'tmux', paneId: '%1' }, rootPid: 10, cwd: '/work' }])], ['tmux'], 999)

    expect(processRows).toHaveBeenCalledTimes(1)
    expect(agentCommandOwnershipSnapshotAsync).toHaveBeenCalledTimes(1)
  })

  it('says the table could not be read when there is a pane and ps failed', async () => {
    processRows.mockResolvedValue(null)
    const probe = await probeTerminalAgents([backendWith([{ runtime: { backend: 'tmux', paneId: '%1' }, rootPid: 10, cwd: '/work' }])], ['tmux'], 999)

    expect(probe.processTableAvailable).toBe(false)
  })
})

describe('a discovery pass after one that saw a pane', () => {
  it('reads the table beside the panes, and stops once a pass has seen none', async () => {
    const pane: TerminalRootObservation = { runtime: { backend: 'tmux', paneId: '%1' }, rootPid: 10, cwd: '/work' }
    let roots: TerminalRootObservation[] = []
    const order: string[] = []
    const backend = { name: 'tmux', instanceId: 'tmux', inventory: async () => { order.push('panes'); return { state: 'available', roots } } } as unknown as TerminalBackend
    processRows.mockImplementation(async () => { order.push('ps'); return [row(10, 1, 'bash')] })
    const pass = async (now: TerminalRootObservation[]) => { roots = now; order.length = 0; await probeTerminalAgents([backend], ['tmux'], 999); return [...order] }

    await pass([])
    expect(await pass([pane]), 'the first pane: listed, then read under').toEqual(['panes', 'ps'])
    expect(await pass([pane]), 'while there are panes: read beside them').toEqual(['ps', 'panes'])
    expect(await pass([]), 'the pass that finds them gone').toEqual(['ps', 'panes'])
    expect(await pass([]), 'at rest again').toEqual(['panes'])
  })
})

/**
 * A pass every 30 s at rest, and one within 5 s of activity, still asked each pane's engine process the same questions
 * every time: its profile home, its store, its namespace, how it matches each engine (#5674). A process's answers
 * hold while it runs, so they are kept until it leaves the panes or the engines on PATH change.
 */
describe('a discovery pass over the same engine process', () => {
  const pane: TerminalRootObservation = { runtime: { backend: 'tmux', paneId: '%1' }, rootPid: 10, cwd: '/work' }
  const probe = (engine: string) => {
    processRows.mockResolvedValue([row(10, 1, 'bash'), row(11, 10, engine)])
    return probeTerminalAgents([backendWith([pane])], ['tmux'], 999)
  }

  it('a second probe over the same Codex process reads its profile home once', async () => {
    probeProfileHome.mockResolvedValue('/home/codex-work')

    await probe('codex')
    const second = await probe('codex')

    expect(probeProfileHome).toHaveBeenCalledOnce()
    expect(second.agents).toMatchObject([{ engine: 'codex', codexHome: '/home/codex-work' }])
  })

  it('reads it again while no rollout named it, and once the process left the panes', async () => {
    probeProfileHome.mockResolvedValueOnce(undefined).mockResolvedValue('/home/codex-work')

    await probe('codex')
    await probe('codex')
    await probe('codex')
    expect(probeProfileHome).toHaveBeenCalledTimes(2)

    processRows.mockResolvedValue([row(10, 1, 'bash')])
    await probeTerminalAgents([backendWith([])], ['tmux'], 999)
    await probe('codex')
    expect(probeProfileHome).toHaveBeenCalledTimes(3)
  })

  it('and over the same Hermes process its home and sandbox once', async () => {
    probeHermesHome.mockResolvedValue('/sandbox/hermes')
    probeHermesSandbox.mockResolvedValue({ cwd: '/inside', hostCwd: '/host/inside' })

    await probe('hermes')
    const second = await probe('hermes')

    expect(probeHermesHome).toHaveBeenCalledOnce()
    expect(probeHermesSandbox).toHaveBeenCalledOnce()
    expect(second.agents).toMatchObject([{
      engine: 'hermes', cwd: '/host/inside', hermesHome: '/sandbox/hermes', hermesHomeDerived: true, sandbox: { cwd: '/inside' },
    }])
  })

  it('scores a known process against the engines once per ownership fingerprint', async () => {
    const empty = mkdtempSync(join(tmpdir(), 'harness-engines-'))
    try {
      await probe('codex')
      expect(engineProcessMatchScore).toHaveBeenCalled()
      engineProcessMatchScore.mockClear()

      const second = await probe('codex')
      expect(engineProcessMatchScore).not.toHaveBeenCalled()
      expect(second.agents).toMatchObject([{ engine: 'codex' }])

      // Another PATH is another set of engine commands: every process is scored again.
      vi.stubEnv('PATH', empty)
      await probe('codex')
      expect(engineProcessMatchScore).toHaveBeenCalled()
    } finally {
      rmSync(empty, { recursive: true, force: true })
    }
  })
})
