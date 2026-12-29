import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import type * as CodexProfilesModule from './codexProfiles.js'

// Pass-through, recording what the shared writer does on disk: the renames and the opens.
// And a read of [failRead] fails, as EMFILE (too many open files) does for a moment.
const disk = vi.hoisted(() => ({ events: [] as string[], failRead: '' }))
vi.mock('node:fs', async original => {
  const actual = await original<typeof import('node:fs')>()
  return { ...actual,
    readFileSync: ((...args: Parameters<typeof actual.readFileSync>) => {
      if (disk.failRead && args[0] === disk.failRead) throw Object.assign(new Error('EMFILE: fixture'), { code: 'EMFILE' })
      return actual.readFileSync(...args)
    }) as typeof actual.readFileSync,
    renameSync: (...args: Parameters<typeof actual.renameSync>) => {
      disk.events.push(`rename ${String(args[1])}`)
      return actual.renameSync(...args)
    },
    openSync: (...args: Parameters<typeof actual.openSync>) => {
      disk.events.push(`open ${String(args[0])}`)
      return actual.openSync(...args)
    },
  }
})

let dataDir = ''
let home = ''

async function loadModule(): Promise<typeof CodexProfilesModule> {
  vi.resetModules()
  process.env.ADAPTER_DATA_DIR = dataDir
  return import('./codexProfiles.js')
}

const emptyDiscovery = { home: '/nonexistent-empty-home', environment: {} }

describe('codexProfiles', () => {
  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'codex-profiles-data-'))
    // By its real path: a link realpath-resolves everything it returns, and macOS's
    // tmpdir sits behind a /var → /private/var symlink that would otherwise make the resolved path
    // disagree with the literal folder these tests just created. In the temporary folder: made in the home
    // folder, this once made and removed folders in the developer's profile (Windows reads USERPROFILE, not HOME).
    home = realpathSync(mkdtempSync(join(tmpdir(), '.codex-profiles-test-')))
  })

  afterEach(() => {
    vi.restoreAllMocks()
    rmSync(dataDir, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
    delete process.env.ADAPTER_DATA_DIR
  })

  it('a root has no folder name: its label is the path', async () => {
    const { profileLabel } = await loadModule()
    expect(profileLabel('/', 'darwin')).toBe('/')
  })

  it('linkCodexProfile persists the resolved path on this machine', async () => {
    const { linkCodexProfile } = await loadModule()
    const folder = join(home, '.codex-linked')
    mkdirSync(folder)
    expect(await linkCodexProfile(folder)).toEqual({ path: folder, label: '.codex-linked' })
    const persisted = JSON.parse(readFileSync(join(dataDir, 'codex-profiles.json'), 'utf8'))
    expect(persisted).toEqual([folder])
  })

  // Windows cannot flush a folder (syncStateDirectory skips it) and has no mode bits to refuse.
  it.skipIf(process.platform === 'win32')('the list is written by the shared helper', async () => {
    const { linkCodexProfile } = await loadModule()
    const file = join(dataDir, 'codex-profiles.json')
    const folder = join(home, '.codex-linked')
    mkdirSync(folder)
    disk.events = []
    await linkCodexProfile(folder)
    const renamed = disk.events.indexOf(`rename ${file}`)
    expect(renamed).toBeGreaterThanOrEqual(0)
    expect(disk.events.indexOf(`open ${dataDir}`, renamed)).toBeGreaterThan(renamed)

    chmodSync(file, 0o660)
    await expect(linkCodexProfile(join(home, '.codex-linked'))).rejects.toThrow('state file is group/world writable')
    expect(statSync(file).mode & 0o777).toBe(0o660)
  })

  it('a torn profile list is set aside, not written over', async () => {
    const { linkCodexProfile } = await loadModule()
    const file = join(dataDir, 'codex-profiles.json')
    // What a reader saw while another process was writing it.
    writeFileSync(file, '["/a', { mode: 0o600 })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const folder = join(home, '.codex-linked')
    mkdirSync(folder)

    expect(await linkCodexProfile(folder)).toEqual({ path: folder, label: '.codex-linked' })

    expect(readFileSync(`${file}.unreadable`, 'utf8')).toBe('["/a')
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual([folder])
    expect(warn).toHaveBeenCalledWith(
      '[state] codex-profiles.json could not be read (not valid JSON); kept as codex-profiles.json.unreadable, starting empty.')
  })

  it('a profile list that cannot be read for a moment is not written over', async () => {
    const { linkCodexProfile } = await loadModule()
    const file = join(dataDir, 'codex-profiles.json')
    const kept = join(home, '.codex-kept')
    const folder = join(home, '.codex-linked')
    mkdirSync(kept)
    mkdirSync(folder)
    writeFileSync(file, JSON.stringify([kept]), { mode: 0o600 })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    disk.failRead = file
    try {
      await expect(linkCodexProfile(folder)).rejects.toThrow('codex-profiles.json could not be read (EMFILE)')
    } finally { disk.failRead = '' }
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual([kept])
    expect(existsSync(`${file}.unreadable`)).toBe(false)
  })

  // Windows has no mode bits to refuse.
  it.skipIf(process.platform === 'win32')('a list another account could write is not set aside', async () => {
    const { linkCodexProfile, listCodexProfiles } = await loadModule()
    const file = join(dataDir, 'codex-profiles.json')
    const folder = join(home, '.codex-linked')
    mkdirSync(folder)
    writeFileSync(file, JSON.stringify([folder]))
    chmodSync(file, 0o664)
    expect((await listCodexProfiles([], emptyDiscovery)).profiles).toEqual([])

    writeFileSync(file, '["/a')
    expect((await listCodexProfiles([], emptyDiscovery)).profiles).toEqual([])
    expect(existsSync(`${file}.unreadable`)).toBe(false)
    await expect(linkCodexProfile(folder)).rejects.toThrow('state file is group/world writable')
    expect(readFileSync(file, 'utf8')).toBe('["/a')
  })

  it('linkCodexProfile refuses a folder that does not exist', async () => {
    const { linkCodexProfile } = await loadModule()
    expect(await linkCodexProfile(join(home, 'ghost'))).toEqual({ error: 'NOT_FOUND' })
  })

  it('unlinkCodexProfile drops the entry equal to path; with none, nothing is written', async () => {
    const { linkCodexProfile, unlinkCodexProfile } = await loadModule()
    const file = join(dataDir, 'codex-profiles.json')
    const [a, b] = [join(home, '.codex-a'), join(home, '.codex-b')]
    for (const folder of [a, b]) { mkdirSync(folder); await linkCodexProfile(folder) }

    expect(await unlinkCodexProfile(a)).toEqual({ unlinked: true })
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual([b])

    const before = statSync(file)
    expect(await unlinkCodexProfile(join(home, '.codex-c'))).toEqual({ unlinked: false })
    const after = statSync(file)
    expect([after.ino, after.mtimeMs]).toEqual([before.ino, before.mtimeMs])
  })

  // A folder on a volume that is gone would hold the accounts service for as long as the system waits for it.
  it('linkCodexProfile looks through answered: a folder that doesn\'t answer is NOT_FOUND, and nothing is written', async () => {
    const dead = join(home, '.codex-dead')
    mkdirSync(dead)
    vi.doMock('../accounts/answered.js', async original => {
      const actual = await original<typeof import('../accounts/answered.js')>()
      return { ...actual, answered: <T>(path: string, ask: () => Promise<T>): Promise<T> =>
        path === dead ? Promise.reject(actual.noAnswer()) : actual.answered(path, ask) }
    })
    try {
      const { linkCodexProfile } = await loadModule()
      expect(await linkCodexProfile(dead)).toEqual({ error: 'NOT_FOUND' })
      expect(existsSync(join(dataDir, 'codex-profiles.json'))).toBe(false)
    } finally {
      vi.doUnmock('../accounts/answered.js')
    }
  })

  // One on a volume that is gone would hold the accounts service, and every list after it, for as long as the system waits.
  it('listCodexProfiles leaves out a linked folder that doesn\'t answer, and lists the rest', async () => {
    const [live, dead] = [join(home, '.codex-live'), join(home, '.codex-dead')]
    for (const folder of [live, dead]) mkdirSync(folder)
    writeFileSync(join(dataDir, 'codex-profiles.json'), JSON.stringify([live, dead]), { mode: 0o600 })
    vi.doMock('../accounts/answered.js', async original => {
      const actual = await original<typeof import('../accounts/answered.js')>()
      return { ...actual, answered: <T>(path: string, ask: () => Promise<T>): Promise<T> =>
        path === dead ? Promise.reject(actual.noAnswer()) : actual.answered(path, ask) }
    })
    try {
      const { listCodexProfiles } = await loadModule()
      const began = performance.now()
      const listed = await listCodexProfiles([], emptyDiscovery)
      expect(listed.profiles).toEqual([{ path: live, label: '.codex-live' }])
      expect(performance.now() - began).toBeLessThan(2_000)
      // It may be there still: a listing without it is not the machine's whole list, so nothing is taken away on it
      // (lib/connectors/agents.ts recordedProfiles).
      expect(listed.complete).toBe(false)
    } finally {
      vi.doUnmock('../accounts/answered.js')
    }
  })

  it('listCodexProfiles returns a previously linked folder', async () => {
    const { linkCodexProfile, listCodexProfiles } = await loadModule()
    const folder = join(home, '.codex-linked')
    mkdirSync(folder)
    await linkCodexProfile(folder)
    // A link is a folder this machine knows (New Harness makes them).
    expect((await listCodexProfiles([], emptyDiscovery)).profiles).toEqual([{ path: folder, label: '.codex-linked' }])
  })

  it('listCodexProfiles drops a linked folder that has since vanished', async () => {
    const { linkCodexProfile, listCodexProfiles } = await loadModule()
    const folder = join(home, '.codex-linked')
    mkdirSync(folder)
    await linkCodexProfile(folder)
    rmSync(folder, { recursive: true, force: true })
    // Gone is known: the listing is whole without it.
    expect(await listCodexProfiles([], emptyDiscovery)).toEqual({ profiles: [], complete: true })
  })

  it('listCodexProfiles includes observedPaths without requiring them to be linked', async () => {
    const { listCodexProfiles } = await loadModule()
    const folder = join(home, '.codex-observed')
    mkdirSync(folder)
    expect((await listCodexProfiles([folder], emptyDiscovery)).profiles).toEqual([{ path: folder, label: '.codex-observed' }])
  })

  it('listCodexProfiles includes freshly discovered folders', async () => {
    const { listCodexProfiles } = await loadModule()
    mkdirSync(join(home, '.codex'))
    writeFileSync(join(home, '.codex', 'config.toml'), '')
    expect((await listCodexProfiles([], { home, environment: {} })).profiles).toEqual([
      { path: join(home, '.codex'), label: '.codex' },
    ])
  })

  it('listCodexProfiles dedupes linked, observed and discovered copies of the same folder', async () => {
    const { linkCodexProfile, listCodexProfiles } = await loadModule()
    const folder = join(home, '.codex')
    mkdirSync(folder)
    writeFileSync(join(folder, 'config.toml'), '')
    await linkCodexProfile(folder)
    expect((await listCodexProfiles([folder], { home, environment: {} })).profiles).toEqual([{ path: folder, label: '.codex' }])
  })

  it('listCodexProfiles sorts by label (case-insensitive), then by path', async () => {
    const { listCodexProfiles } = await loadModule()
    const b = join(home, '.codex-Beta')
    const a = join(home, '.codex-alpha')
    mkdirSync(a)
    mkdirSync(b)
    expect((await listCodexProfiles([a, b], emptyDiscovery)).profiles).toEqual([
      { path: a, label: '.codex-alpha' },
      { path: b, label: '.codex-Beta' },
    ])
  })

  it('listCodexProfiles never throws when the state file is malformed', async () => {
    const { listCodexProfiles } = await loadModule()
    writeFileSync(join(dataDir, 'codex-profiles.json'), 'not json', { mode: 0o600 })
    expect((await listCodexProfiles([], emptyDiscovery)).profiles).toEqual([])
  })

  /** As queueHome reads them: each home with its resolved sessions folder. */
  const listed = (...homes: string[]) => homes.map((home) => ({ home, sessions: resolve(home, 'sessions') }))

  it('the trusted homes are the own ones, each also by its real path, then the linked ones as stored, once, deepest first', async () => {
    const { trustedCodexHomes } = await loadModule()
    const real = (path: string) => path === '/o' ? '/private/o' : path === '/gone' ? null : path
    expect(trustedCodexHomes(() => ['/o'], () => 0, () => ['/l'], real)()).toEqual(listed('/private/o', '/o', '/l'))
    // Linked by its real path, and an own home whose real path cannot be read now.
    expect(trustedCodexHomes(() => ['/o', '/gone'], () => 0, () => ['/private/o', '/l'], real)())
      .toEqual(listed('/private/o', '/o', '/gone', '/l'))
  })

  // queueHome takes the first whose sessions folder holds the rollout: a home inside another's is the session's.
  it('a home inside another home\'s sessions folder comes before it, each sessions folder resolved', async () => {
    const { trustedCodexHomes } = await loadModule()
    expect(trustedCodexHomes(() => ['/h/a', '/h/x/../y'], () => 0, () => ['/h/a/sessions/b'], (path) => path)())
      .toEqual([...listed('/h/a/sessions/b', '/h/a'), { home: '/h/x/../y', sessions: resolve('/h/y/sessions') }])
  })

  // An added account's conversations are System default's by a link (#5900): a session there runs under whichever account
  // its hook names, never the one its rollout's path picks.
  it('an own home whose sessions folder is another own home\'s says so, by the folder each really is', async () => {
    const { trustedCodexHomes } = await loadModule()
    const real = (path: string) => path === '/a/sessions' ? '/d/sessions' : path === '/gone/sessions' ? null : path
    expect(trustedCodexHomes(() => ['/d', '/a', '/b', '/gone'], () => 0, () => ['/l'], real)()).toEqual([
      { ...listed('/d')[0], shared: true }, { ...listed('/a')[0], shared: true }, ...listed('/b', '/gone', '/l'),
    ])
  })

  // linkCodexProfile stores a profile by its real path: a linked home on a dead network volume never blocks a look.
  it('only the own homes are asked their real path, and their sessions folder\'s, never a linked one', async () => {
    const { trustedCodexHomes } = await loadModule()
    const real = vi.fn((path: string) => path)
    trustedCodexHomes(() => ['/o'], () => 0, () => ['/l1', '/l2'], real)()
    expect(real.mock.calls).toEqual([['/o'], [resolve('/o', 'sessions')]])
  })

  it('the own homes are held 1 s, the linked list and the real paths 30 s', async () => {
    const { trustedCodexHomes, OWN_HOMES_MS, TRUSTED_HOMES_MS } = await loadModule()
    expect([OWN_HOMES_MS, TRUSTED_HOMES_MS]).toEqual([1_000, 30_000])
    let clock = 0
    let ownHomes = ['/o']
    const own = vi.fn(() => ownHomes)
    const read = vi.fn(() => ['/l'])
    const real = vi.fn((path: string) => path)
    const homes = trustedCodexHomes(own, () => clock, read, real)
    for (let call = 0; call < 100; call++) {
      clock = call * 9
      homes()
    }
    expect([own, read, real].map((fn) => fn.mock.calls.length)).toEqual([1, 1, 2])

    // An adopted home counts within the second.
    ownHomes = ['/o', '/adopted']
    clock = 1_000
    expect(homes()).toEqual(listed('/o', '/adopted', '/l'))
    expect([own, read, real].map((fn) => fn.mock.calls.length)).toEqual([2, 1, 4])
    clock = 1_999
    homes()
    expect(own).toHaveBeenCalledTimes(2)

    clock = 30_000
    homes()
    expect([own, read, real].map((fn) => fn.mock.calls.length)).toEqual([3, 2, 8])
  })
})
