import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type * as CodexHomesModule from './codexHomes.js'

const host = vi.hoisted(() => ({ win32: false }))
vi.mock('../engines/kit/windowsFiles.js', async original => {
  const actual = await original<typeof import('../engines/kit/windowsFiles.js')>()
  return { ...actual, hostPlatform: () => host.win32 ? 'win32' : actual.hostPlatform() }
})

let dataDir = ''
let home = ''

async function loadModule(): Promise<typeof CodexHomesModule> {
  vi.resetModules()
  vi.stubEnv('ADAPTER_DATA_DIR', dataDir)
  return import('./codexHomes.js')
}

/** An absolute path on this host, as a link takes it: a drive letter's on Windows. */
const abs = (name: string): string => process.platform === 'win32' ? `C:\\${name}` : `/${name}`

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'codex-homes-data-'))
  // By its real path: what resolves is a real path, and macOS's temporary folder is behind a link (/var).
  home = realpathSync(mkdtempSync(join(tmpdir(), 'codex-homes-')))
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  rmSync(dataDir, { recursive: true, force: true })
  rmSync(home, { recursive: true, force: true })
})

describe('codexHomes', () => {
  it('resolveCodexProfilePath rejects a relative path', async () => {
    const { resolveCodexProfilePath } = await loadModule()
    expect(resolveCodexProfilePath('relative/codex')).toEqual({ error: 'INVALID_PATH' })
  })

  // #4183: on Windows a CODEX_HOME is `C:\\…`, and the check that wanted a leading '/' refused every one.
  it('resolveCodexProfilePath on Windows takes a drive-letter folder and refuses a POSIX one', async () => {
    host.win32 = true
    try {
      const { resolveCodexProfilePath } = await loadModule()
      expect(resolveCodexProfilePath('Z:\\no\\such\\.codex-work')).toEqual({ error: 'NOT_FOUND' })
      expect(resolveCodexProfilePath('/Users/u/.codex-work')).toEqual({ error: 'INVALID_PATH' })
    } finally {
      host.win32 = false
    }
  })

  it('resolveCodexProfilePath rejects a path with control characters', async () => {
    const { resolveCodexProfilePath } = await loadModule()
    expect(resolveCodexProfilePath('/tmp/codex\nhome')).toEqual({ error: 'INVALID_PATH' })
  })

  it('resolveCodexProfilePath rejects a folder that does not exist', async () => {
    const { resolveCodexProfilePath } = await loadModule()
    expect(resolveCodexProfilePath(join(home, 'nope'))).toEqual({ error: 'NOT_FOUND' })
  })

  it('resolveCodexProfilePath rejects a path that is a file, not a directory', async () => {
    const { resolveCodexProfilePath } = await loadModule()
    const file = join(home, 'not-a-dir')
    writeFileSync(file, '')
    expect(resolveCodexProfilePath(file)).toEqual({ error: 'NOT_FOUND' })
  })

  it('resolveCodexProfilePath accepts and resolves an existing absolute folder', async () => {
    const { resolveCodexProfilePath } = await loadModule()
    const folder = join(home, '.codex-work')
    mkdirSync(folder)
    expect(resolveCodexProfilePath(folder)).toEqual({ path: folder, label: '.codex-work' })
  })

  // Windows has no mode bits: the data folder's place protects the list there.
  it.skipIf(process.platform === 'win32')('the linked homes are read and the list keeps its mode', async () => {
    const { readLinkedCodexHomes } = await loadModule()
    const file = join(dataDir, 'codex-profiles.json')
    writeFileSync(file, JSON.stringify(['/a', '/b']))
    chmodSync(file, 0o600)
    expect(readLinkedCodexHomes()).toEqual(['/a', '/b'])

    // The linker's reader makes this one 0o600.
    chmodSync(file, 0o640)
    expect(readLinkedCodexHomes()).toEqual(['/a', '/b'])
    expect(statSync(file).mode & 0o777).toBe(0o640)
  })

  it.skipIf(process.platform === 'win32')('a linked list another account could write names no home', async () => {
    const { readLinkedCodexHomes } = await loadModule()
    const file = join(dataDir, 'codex-profiles.json')
    writeFileSync(file, JSON.stringify(['/a']))
    for (const mode of [0o660, 0o606]) {
      chmodSync(file, mode)
      expect(readLinkedCodexHomes()).toEqual([])
      expect(statSync(file).mode & 0o777).toBe(mode)
    }
  })

  it.skipIf(process.platform === 'win32')('a link at the linked list names no home', async () => {
    const { readLinkedCodexHomes } = await loadModule()
    const elsewhere = join(home, 'elsewhere.json')
    writeFileSync(elsewhere, JSON.stringify(['/a']))
    chmodSync(elsewhere, 0o600)
    symlinkSync(elsewhere, join(dataDir, 'codex-profiles.json'))
    expect(readLinkedCodexHomes()).toEqual([])
  })

  it('a linked list that is not JSON names no home and stays where it is', async () => {
    const { readLinkedCodexHomes } = await loadModule()
    const file = join(dataDir, 'codex-profiles.json')
    writeFileSync(file, '["/a', { mode: 0o600 })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(readLinkedCodexHomes()).toEqual([])
    expect(readFileSync(file, 'utf8')).toBe('["/a')
    expect(existsSync(`${file}.unreadable`)).toBe(false)
    expect(warn).not.toHaveBeenCalled()
  })

  it('a missing linked list, or one over 1 MiB, names no home', async () => {
    const { readLinkedCodexHomes } = await loadModule()
    expect(readLinkedCodexHomes()).toEqual([])
    writeFileSync(join(dataDir, 'codex-profiles.json'), JSON.stringify(['/a', 'x'.repeat(1024 * 1024)]), { mode: 0o600 })
    expect(readLinkedCodexHomes()).toEqual([])
  })

  it('a linked list names its first 256 homes', async () => {
    const { readLinkedCodexHomes } = await loadModule()
    const listed = Array.from({ length: 300 }, (_, i) => abs(`h${i}`))
    writeFileSync(join(dataDir, 'codex-profiles.json'), JSON.stringify(listed), { mode: 0o600 })
    expect(readLinkedCodexHomes()).toEqual(listed.slice(0, 256))
  })

  // The queue loads the home's config.toml: an entry no link could have written (resolveCodexProfilePath) names none.
  it('a linked list names only absolute homes of at most 4096 characters with no control character', async () => {
    const { readLinkedCodexHomes } = await loadModule()
    const longest = abs('x').padEnd(4096, 'x')
    const listed = [abs('a'), 'relative/b', abs('c\nd'), abs('e\x7f'), longest, `${longest}x`, abs('f')]
    writeFileSync(join(dataDir, 'codex-profiles.json'), JSON.stringify(listed), { mode: 0o600 })
    expect(readLinkedCodexHomes()).toEqual([abs('a'), longest, abs('f')])
  })
})
