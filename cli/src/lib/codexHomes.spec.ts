import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type * as CodexHomesModule from './codexHomes.js'

// Pass-through, recording each folder looked at. [gone]: a folder removed between its check and its real path.
const disk = vi.hoisted(() => ({ asked: [] as string[], gone: '' }))
vi.mock('fs', async original => {
  const actual = await original<typeof import('fs')>()
  return { ...actual,
    statSync: ((...args: Parameters<typeof actual.statSync>) => { disk.asked.push(String(args[0])); return actual.statSync(...args) }) as typeof actual.statSync,
    realpathSync: Object.assign((...args: Parameters<typeof actual.realpathSync>) => {
      disk.asked.push(String(args[0]))
      if (disk.gone && args[0] === disk.gone) throw Object.assign(new Error('ENOENT: fixture'), { code: 'ENOENT' })
      return actual.realpathSync(...args)
    },
      { native: actual.realpathSync.native }),
  }
})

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

  it('resolveCodexProfilePath rejects a folder that goes as it is resolved', async () => {
    const { resolveCodexProfilePath } = await loadModule()
    disk.gone = home
    try { expect(resolveCodexProfilePath(home)).toEqual({ error: 'NOT_FOUND' }) } finally { disk.gone = '' }
  })

  // Windows takes no control character in a name.
  it.skipIf(process.platform === 'win32')('resolveCodexProfilePath rejects a link to a folder no link could name', async () => {
    const { resolveCodexProfilePath } = await loadModule()
    mkdirSync(join(home, 'codex\nhome'))
    symlinkSync(join(home, 'codex\nhome'), join(home, 'plain'))
    expect(resolveCodexProfilePath(join(home, 'plain'))).toEqual({ error: 'INVALID_PATH' })
  })

  it('a root has no folder name: its label is the path', async () => {
    const { profileLabel } = await loadModule()
    expect(profileLabel('/', 'darwin')).toBe('/')
  })

  it('the linked paths are read to list them and to change them, none when there is no list', async () => {
    const { readLinkedPaths, linkedPathsToChange } = await loadModule()
    expect([readLinkedPaths(), linkedPathsToChange()]).toEqual([new Set(), new Set()])
    writeFileSync(join(dataDir, 'codex-profiles.json'), JSON.stringify(['/a', 7, '/b']), { mode: 0o600 })
    expect([readLinkedPaths(), linkedPathsToChange()]).toEqual([new Set(['/a', '/b']), new Set(['/a', '/b'])])
  })

  // Read as none by a change, the next link would drop every other profile.
  it.skipIf(process.platform === 'win32')('a list another account could write is listed as none, and a change of it throws', async () => {
    const { readLinkedPaths, linkedPathsToChange } = await loadModule()
    const file = join(dataDir, 'codex-profiles.json')
    writeFileSync(file, JSON.stringify(['/a']))
    chmodSync(file, 0o664)
    expect(readLinkedPaths()).toEqual(new Set())
    expect(() => linkedPathsToChange()).toThrow('state file is group/world writable')
  })

  it('a torn list is set aside and listed as none', async () => {
    const { readLinkedPaths } = await loadModule()
    const file = join(dataDir, 'codex-profiles.json')
    writeFileSync(file, '["/a', { mode: 0o600 })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(readLinkedPaths()).toEqual(new Set())
    expect(readFileSync(`${file}.unreadable`, 'utf8')).toBe('["/a')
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

// A home's settings run commands as the owner: anyone but the owner's app may start Codex only in one of these.
describe('listedCodexHome', () => {
  const folder = (name: string): string => { const path = join(home, name); mkdirSync(path); return path }
  /** The list as a link writes it: real paths, this account's alone. */
  const link = (...homes: string[]): void => writeFileSync(join(dataDir, 'codex-profiles.json'), JSON.stringify(homes), { mode: 0o600 })
  /** A link to a folder: a junction on Windows, which needs no right to make. */
  const linkTo = (target: string, name: string): string => { const path = join(home, name); symlinkSync(target, path, 'junction'); return path }

  it('a linked home is listed, by its real path and through a link to it, and the answer is the real folder', async () => {
    const work = folder('.codex-work')
    link(work)
    const { listedCodexHome } = await loadModule()
    expect(listedCodexHome(work)).toBe(work)
    expect(listedCodexHome(linkTo(work, 'work'))).toBe(work)
  })

  it('the machine\'s default is listed, linked by no one, by its real path and as CODEX_HOME spells it', async () => {
    const own = folder('.codex')
    const spelled = linkTo(own, 'own')
    vi.stubEnv('CODEX_HOME', spelled)
    const { listedCodexHome } = await loadModule()
    expect(listedCodexHome(own)).toBe(own)
    expect(listedCodexHome(spelled)).toBe(own)
  })

  it('a home that is neither is not listed, nor a folder inside a linked one, nor one that is gone', async () => {
    const work = folder('.codex-work')
    const gone = join(home, '.codex-gone')
    link(work, gone)
    vi.stubEnv('CODEX_HOME', join(home, '.codex-none'))
    const { listedCodexHome } = await loadModule()
    expect(listedCodexHome(folder('.codex-other'))).toBeNull()
    expect(listedCodexHome(folder(join('.codex-work', 'inside')))).toBeNull()
    expect(listedCodexHome(gone)).toBeNull()
    expect(listedCodexHome(join(home, '.codex-none'))).toBeNull()
    expect(listedCodexHome('relative/codex')).toBeNull()
  })

  // Windows has no mode bits: the data folder's place protects the list there.
  it.skipIf(process.platform === 'win32')('a list another account can write lists nothing, and is left as it is', async () => {
    const work = folder('.codex-work')
    link(work)
    const file = join(dataDir, 'codex-profiles.json')
    chmodSync(file, 0o660)
    const { listedCodexHome } = await loadModule()
    expect(listedCodexHome(work)).toBeNull()
    expect(statSync(file).mode & 0o777).toBe(0o660)
  })

  // A linked home on a network volume that is gone would hold the core for as long as the system waits for it.
  it('only the home asked about and the default are looked at, never another linked one', async () => {
    const work = folder('.codex-work')
    const own = folder('.codex')
    const other = join(home, '.codex-on-a-dead-volume')
    link(other, work)
    vi.stubEnv('CODEX_HOME', own)
    const { listedCodexHome } = await loadModule()
    disk.asked = []
    expect(listedCodexHome(work)).toBe(work)
    expect(listedCodexHome(folder('.codex-other'))).toBeNull()
    expect(disk.asked).toContain(work)
    expect(disk.asked).toContain(own)
    expect(disk.asked).not.toContain(other)
  })

  it('on Windows a network or device home is not listed, and is never looked at', async () => {
    host.win32 = true
    try {
      const refused = ['\\\\server\\share\\.codex', '\\\\?\\C:\\Users\\u\\.codex', '\\\\.\\C:\\Users\\u\\.codex', 'C:.codex']
      link(...refused)
      vi.stubEnv('CODEX_HOME', refused[0])
      const { listedCodexHome } = await loadModule()
      disk.asked = []
      for (const path of refused) expect(listedCodexHome(path), path).toBeNull()
      expect(disk.asked).toEqual([])
    } finally {
      host.win32 = false
    }
  })
})
