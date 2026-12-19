// One look at who has which conversation open reads PATH once, whatever engines it asks (support.ts ownershipOf).
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as engineBin from '../../engineBin.js'
import { externalProviders } from './index.js'
import { ownershipOf } from './support.js'
import type { ProcessView } from './types.js'

vi.mock('../../engineBin.js', async (real) => {
  const actual = await real<typeof import('../../engineBin.js')>()
  return { ...actual, agentCommandOwnershipSnapshot: vi.fn(actual.agentCommandOwnershipSnapshot), agentCommandOwnershipSnapshotAsync: vi.fn(actual.agentCommandOwnershipSnapshotAsync) }
})
const inLine = vi.mocked(engineBin.agentCommandOwnershipSnapshot)
const offLoop = vi.mocked(engineBin.agentCommandOwnershipSnapshotAsync)

let home = ''
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'ownership-'))
  vi.stubEnv('PATH', home)
  inLine.mockClear()
  offLoop.mockClear()
})
afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(home, { recursive: true, force: true })
})

const look = (): ProcessView => ({
  list: async () => [{ pid: 5, ppid: 1, executable: 'zsh', args: 'zsh' }], alive: () => true,
  openFiles: async () => new Map(), openFilesOf: async () => new Map(), cwds: async () => new Map(),
})

describe('which files each engine\'s commands are, for one look', () => {
  it('is read once for every engine\'s reader, off the loop, and anew at the next look', async () => {
    const at = (name: string) => join(home, name)
    const providers = externalProviders({
      claudeProjectsDir: at('claude'), codexHome: at('codex'), cursorConfigDir: at('cursor'), cursorDataDir: at('cursor'), grokHome: at('grok'),
      copilotHome: at('copilot'), opencodeDb: at('opencode.db'), kiloDb: at('kilo.db'), hermesRoot: at('hermes'), devinHome: at('devin'),
      piAgentDir: at('pi'), commandcodeHome: at('commandcode'), museHome: at('muse'), agyHome: at('agy'), openclawStateDir: at('openclaw'),
    })
    for (let n = 1; n <= 2; n++) {
      const view = look()
      for (const provider of providers) expect(await provider.owners?.(view) ?? []).toEqual([])
      expect([offLoop.mock.calls.length, inLine.mock.calls.length]).toEqual([n, 0])
    }
  })

  it('is read in line when the read off the loop fails', async () => {
    offLoop.mockRejectedValueOnce(new Error('PATH moved'))
    const view = look()
    expect(await ownershipOf(view)).toEqual(engineBin.agentCommandOwnershipSnapshot())
    expect(ownershipOf(view)).toBe(ownershipOf(view))
    expect(offLoop).toHaveBeenCalledOnce()
  })
})
