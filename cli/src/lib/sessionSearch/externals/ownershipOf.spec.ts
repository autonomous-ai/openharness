// One look at who has which conversation open reads PATH once, whatever engines it asks (support.ts ownershipOf).
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as engineBin from '../../engineBin.js'
import { externalProviders } from './index.js'
import { engineFiles, ownershipOf } from './support.js'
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
  const everyReader = () => {
    const at = (name: string) => join(home, name)
    return externalProviders({
      claudeProjectsDir: at('claude'), codexHome: at('codex'), cursorConfigDir: at('cursor'), cursorDataDir: at('cursor'), grokHome: at('grok'),
      copilotHome: at('copilot'), opencodeDb: at('opencode.db'), kiloDb: at('kilo.db'), hermesRoot: at('hermes'), devinHome: at('devin'),
      piAgentDir: at('pi'), commandcodeHome: at('commandcode'), museHome: at('muse'), agyHome: at('agy'), openclawStateDir: at('openclaw'),
    })
  }

  it('is read once for every engine\'s reader, and anew at the next look', async () => {
    const providers = everyReader()
    for (let n = 1; n <= 2; n++) {
      const view = look()
      for (const provider of providers) expect(await provider.owners?.(view) ?? []).toEqual([])
      expect([offLoop.mock.calls.length, inLine.mock.calls.length]).toEqual([0, n])
    }
  })

  // The core gives the check before a conversation opens 4 s (external_inspect), and a shell is given 5 s to say its PATH.
  it.skipIf(process.platform === 'win32')('never waits for the person\'s login shell: the PATH already known is read', async () => {
    const shell = join(home, 'zsh')
    writeFileSync(shell, '#!/bin/sh\nexec /bin/sleep 30\n', { mode: 0o700 })
    vi.stubEnv('SHELL', shell)
    vi.stubEnv('NODE_ENV', 'production')
    const answered = (async () => { for (const provider of everyReader()) await provider.owners?.(look()); return 'answered' })()
    const late = new Promise((resolve) => { setTimeout(resolve, 2_000, 'late') })
    expect(await Promise.race([answered, late])).toBe('answered')
  })

  it('is the look\'s own read where it has one, and in line when that fails', async () => {
    const own = engineBin.agentCommandOwnershipSnapshot()
    inLine.mockClear()
    const view = { ...look(), ownership: vi.fn(async () => own) }
    expect(await ownershipOf(view)).toBe(own)
    expect(await ownershipOf(view)).toBe(own)
    expect([view.ownership.mock.calls.length, inLine.mock.calls.length]).toEqual([1, 0])
    expect(await ownershipOf({ ...look(), ownership: async () => { throw new Error('PATH moved') } })).toEqual(own)
    expect(inLine).toHaveBeenCalledOnce()
  })
})

describe('the read the devices\' looks bring', () => {
  it('is off the loop on Windows, where that loop is the core\'s, and in line when it fails; in line elsewhere', async () => {
    await engineFiles('win32')()
    expect([offLoop.mock.calls.length, inLine.mock.calls.length]).toEqual([1, 0])
    offLoop.mockRejectedValueOnce(new Error('PATH moved'))
    await engineFiles('win32')()
    expect([offLoop.mock.calls.length, inLine.mock.calls.length]).toEqual([2, 1])
    for (const platform of ['darwin', 'linux'] as const) await engineFiles(platform)()
    expect([offLoop.mock.calls.length, inLine.mock.calls.length]).toEqual([2, 3])
  })
})
